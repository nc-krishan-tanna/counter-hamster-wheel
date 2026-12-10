/**
 * U13 NFR5.35, BR5.2, BR7.2: an uploaded export is hostile until read safely. The checks run in
 * order: (1) the directory, from the end records, before any entry; (3) names and methods while
 * listing; (2) every picked entry's header and data inside the file, with no overlap; (5) bytes
 * counted as they inflate, never trusting declared sizes. Nothing is written, extracted to a
 * path or run. yauzl reads the directory and inflates (NFR12.25); names are matched on raw bytes
 * (`decodeStrings: false`), so a `../` name is ignored rather than failing the whole zip.
 */
import { Transform, type Readable } from 'node:stream';
import yauzl from 'yauzl';
import { ExportRefusedError, type ExportFile } from '../../contract.ts';
import { ExportRandomAccessReader, WindowReader } from './reader.ts';

const MB = 1024 * 1024;
export const LIMITS = {
  entries: 100_000,
  directoryBytes: 16 * MB,
  shards: 1_000,
  totalInflated: 2 * 1024 * MB,
  ratio: 100,
  ratioFloor: MB,
} as const;

/** The fixed reasons a whole export is refused (functional design, NFR5.35). */
export const REFUSED = {
  notZip: 'not a zip',
  tooLarge: 'the export is too large to read safely',
  damaged: 'the zip is damaged',
  noConversations: 'no conversations.json: this is not a ChatGPT export',
  duplicate: 'the zip holds the same file twice',
  method: 'the zip uses encryption or compression we do not read',
} as const;

/** Top-level, case-sensitive, no path prefix. */
const PICK = /^conversations(?:-(\d{3,}))?\.json$/;
const EOCD = 0x06054b50;
const ZIP64_LOCATOR = 0x07064b50;
const ZIP64_EOCD = 0x06064b50;
const LOCAL_HEADER = 0x04034b50;

export interface ExportZip {
  /** The picked files, `conversations.json` first, then shards in number order. */
  shards: string[];
  /** The file's inflated bytes; the stream fails with `ExportRefusedError` past a limit. */
  open(name: string): Promise<Readable>;
  close(): void;
}

const refuse = (reason: string) => new ExportRefusedError(reason);

function u64(b: Buffer, at: number) {
  const n = b.readBigUInt64LE(at);
  if (n > BigInt(Number.MAX_SAFE_INTEGER)) throw refuse(REFUSED.tooLarge);
  return Number(n);
}

/** Check 1: the end records give the directory, inside the file and within the limits. */
async function directory(r: WindowReader) {
  const size = r.size;
  if (size < 22) throw refuse(REFUSED.notZip);
  const tailLength = Math.min(size, 20 + 22 + 0xffff);
  const tailAt = size - tailLength;
  const tail = Buffer.from(await r.read(tailAt, tailLength));
  let i = tailLength - 22;
  for (; i >= 0; i -= 1)
    if (tail.readUInt32LE(i) === EOCD && i + 22 + tail.readUInt16LE(i + 20) <= tailLength) break;
  if (i < 0) throw refuse(REFUSED.notZip);
  let entries = tail.readUInt16LE(i + 10);
  let bytes = tail.readUInt32LE(i + 12);
  let offset = tail.readUInt32LE(i + 16);
  let endAt = tailAt + i;
  const z64 = entries === 0xffff || bytes === 0xffffffff || offset === 0xffffffff;
  if (z64 && i >= 20 && tail.readUInt32LE(i - 20) === ZIP64_LOCATOR) {
    const recordAt = u64(tail, i - 20 + 8);
    if (recordAt + 56 > tailAt + i - 20) throw refuse(REFUSED.damaged);
    const record = Buffer.from(await r.read(recordAt, 56));
    if (record.readUInt32LE(0) !== ZIP64_EOCD) throw refuse(REFUSED.damaged);
    entries = u64(record, 32);
    bytes = u64(record, 40);
    offset = u64(record, 48);
    endAt = recordAt;
  }
  if (entries > LIMITS.entries || bytes > LIMITS.directoryBytes) throw refuse(REFUSED.tooLarge);
  if (offset + bytes > endAt) throw refuse(REFUSED.damaged);
  return { offset };
}

const order = (name: string) => {
  const n = PICK.exec(name)?.[1];
  return n === undefined ? -1 : Number(n);
};

/** Opens the export and runs checks 1 to 3; check 5 runs in each stream `open` returns. */
export async function openExport(file: ExportFile): Promise<ExportZip> {
  const r = new WindowReader(file);
  const { offset: directoryAt } = await directory(r);
  let zipfile: yauzl.ZipFile;
  try {
    zipfile = await yauzl.fromRandomAccessReaderPromise(new ExportRandomAccessReader(r), r.size, {
      lazyEntries: true,
      decodeStrings: false,
      autoClose: false,
      validateEntrySizes: true,
    });
  } catch {
    throw refuse(REFUSED.damaged);
  }
  try {
    const picks = new Map<string, yauzl.Entry>();
    try {
      for await (const entry of zipfile.eachEntry()) {
        const name = entry.fileNameRaw.toString('latin1');
        if (!PICK.test(name)) continue;
        if (picks.has(name)) throw refuse(REFUSED.duplicate);
        if (entry.isEncrypted() || (entry.compressionMethod !== 0 && entry.compressionMethod !== 8))
          throw refuse(REFUSED.method);
        picks.set(name, entry);
        if (picks.size > LIMITS.shards) throw refuse(REFUSED.tooLarge);
      }
    } catch (error) {
      throw error instanceof ExportRefusedError ? error : refuse(REFUSED.damaged);
    }
    if (picks.size === 0) throw refuse(REFUSED.noConversations);

    // Check 2: each picked header and its data lie before the directory, and none overlap.
    const ranges: { start: number; end: number }[] = [];
    for (const entry of picks.values()) {
      const at = entry.relativeOffsetOfLocalHeader;
      if (at + 30 > directoryAt) throw refuse(REFUSED.damaged);
      const header = Buffer.from(await r.read(at, 30));
      if (header.readUInt32LE(0) !== LOCAL_HEADER) throw refuse(REFUSED.damaged);
      const end =
        at + 30 + header.readUInt16LE(26) + header.readUInt16LE(28) + entry.compressedSize;
      if (end > directoryAt) throw refuse(REFUSED.damaged);
      ranges.push({ start: at, end });
    }
    ranges.sort((a, b) => a.start - b.start);
    ranges.reduce((previousEnd, range) => {
      if (range.start < previousEnd) throw refuse(REFUSED.damaged);
      return range.end;
    }, 0);

    let total = 0;
    const shards = [...picks.keys()].sort((a, b) => order(a) - order(b));
    return {
      shards,
      close: () => zipfile.close(),
      async open(name) {
        const entry = picks.get(name);
        if (!entry) throw new Error('not a picked file');
        let source: Readable;
        try {
          source = await zipfile.openReadStreamPromise(entry);
        } catch {
          throw refuse(REFUSED.damaged);
        }
        // Check 5: actual bytes, per entry and in total.
        const limit = LIMITS.ratio * Math.max(entry.compressedSize, LIMITS.ratioFloor);
        let count = 0;
        const counted = new Transform({
          transform(chunk: Buffer, _encoding, done) {
            count += chunk.length;
            total += chunk.length;
            if (count > limit || total > LIMITS.totalInflated) {
              source.unpipe(counted);
              source.destroy();
              done(refuse(REFUSED.tooLarge));
            } else done(null, chunk);
          },
        });
        source.on('error', (error) => {
          if (!counted.destroyed)
            counted.destroy(error instanceof ExportRefusedError ? error : refuse(REFUSED.damaged));
        });
        return source.pipe(counted);
      },
    };
  } catch (error) {
    zipfile.close();
    throw error;
  }
}
