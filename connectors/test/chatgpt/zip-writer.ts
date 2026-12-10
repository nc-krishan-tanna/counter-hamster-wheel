/**
 * U13 test-only zip writer (unit-test instructions, Test data): builds zips in memory as a list of
 * parts, so a 200 MB fixture never has to be copied into one buffer. It writes stored and deflate
 * entries and Zip64 records, and on request the hostile shapes NFR5.35 names: wrong sizes,
 * overlapping or out-of-range local header offsets, the encrypted flag, any method number, long
 * central-directory comments and a directory pointing outside the file. Never a real export.
 */
import { crc32, deflateRawSync } from 'node:zlib';

export interface ZipEntrySpec {
  name: string;
  /** The entry's bytes; parts are written one after another (stored entries only). */
  data?: Buffer | Buffer[];
  /** 0 stored (default), 8 deflate; any other number is written as is over stored bytes. */
  method?: number;
  /** Already-deflated bytes and their inflated size and crc, for fixtures built once and reused. */
  deflated?: { bytes: Buffer; size: number; crc: number };
  encrypted?: boolean;
  /** Sizes written in both headers instead of the true ones (a lying header). */
  declaredUncompressed?: number;
  /** The local header offset written in the central directory instead of the true one. */
  offsetOverride?: number;
  /** A central-directory comment (only there), to make a large directory cheaply. */
  comment?: Buffer;
}

export interface ZipOptions {
  zip64?: boolean;
  /** The central directory offset written in the end record instead of the true one. */
  directoryOffsetOverride?: number;
}

export interface BuiltZip {
  parts: Buffer[];
  size: number;
}

const u16 = (n: number) => {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(n);
  return b;
};
const u32 = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n >>> 0);
  return b;
};
const u64 = (n: number) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
  return b;
};
const MAX32 = 0xffffffff;

function body(e: ZipEntrySpec) {
  if (e.deflated)
    return {
      parts: [e.deflated.bytes],
      compressed: e.deflated.bytes.length,
      size: e.deflated.size,
      crc: e.deflated.crc,
      method: 8,
    };
  const raw = e.data === undefined ? [] : Array.isArray(e.data) ? e.data : [e.data];
  const size = raw.reduce((n, p) => n + p.length, 0);
  const crc = raw.reduce((c, p) => crc32(p, c), 0);
  if ((e.method ?? 0) === 8) {
    const bytes = deflateRawSync(Buffer.concat(raw));
    return { parts: [bytes], compressed: bytes.length, size, crc, method: 8 };
  }
  return { parts: raw, compressed: size, size, crc, method: e.method ?? 0 };
}

/** One zip: local headers and data, the central directory, then the end records. */
export function writeZip(entries: readonly ZipEntrySpec[], o: ZipOptions = {}): BuiltZip {
  const parts: Buffer[] = [];
  let offset = 0;
  const push = (b: Buffer) => {
    parts.push(b);
    offset += b.length;
  };
  const central: Buffer[] = [];
  for (const e of entries) {
    const b = body(e);
    const name = Buffer.from(e.name, 'utf8');
    const flags = (e.encrypted ? 1 : 0) | 0x0800;
    const declared = e.declaredUncompressed ?? b.size;
    const at = offset;
    const z64 = o.zip64 === true;
    const localExtra = z64
      ? Buffer.concat([u16(1), u16(16), u64(declared), u64(b.compressed)])
      : Buffer.alloc(0);
    push(
      Buffer.concat([
        u32(0x04034b50),
        u16(z64 ? 45 : 20),
        u16(flags),
        u16(b.method),
        u16(0),
        u16(0x21),
        u32(b.crc),
        u32(z64 ? MAX32 : b.compressed),
        u32(z64 ? MAX32 : declared),
        u16(name.length),
        u16(localExtra.length),
        name,
        localExtra,
      ]),
    );
    for (const p of b.parts) push(p);
    const headerAt = e.offsetOverride ?? at;
    const centralExtra = z64
      ? Buffer.concat([u16(1), u16(24), u64(declared), u64(b.compressed), u64(headerAt)])
      : Buffer.alloc(0);
    const comment = e.comment ?? Buffer.alloc(0);
    central.push(
      Buffer.concat([
        u32(0x02014b50),
        u16(z64 ? 45 : 20),
        u16(z64 ? 45 : 20),
        u16(flags),
        u16(b.method),
        u16(0),
        u16(0x21),
        u32(b.crc),
        u32(z64 ? MAX32 : b.compressed),
        u32(z64 ? MAX32 : declared),
        u16(name.length),
        u16(centralExtra.length),
        u16(comment.length),
        u16(0),
        u16(0),
        u32(0),
        u32(z64 ? MAX32 : headerAt),
        name,
        centralExtra,
        comment,
      ]),
    );
  }
  const directoryAt = offset;
  for (const c of central) push(c);
  const directorySize = offset - directoryAt;
  const writtenAt = o.directoryOffsetOverride ?? directoryAt;
  if (o.zip64) {
    const recordAt = offset;
    push(
      Buffer.concat([
        u32(0x06064b50),
        u64(44),
        u16(45),
        u16(45),
        u32(0),
        u32(0),
        u64(entries.length),
        u64(entries.length),
        u64(directorySize),
        u64(writtenAt),
      ]),
    );
    push(Buffer.concat([u32(0x07064b50), u32(0), u64(recordAt), u32(1)]));
  }
  const count16 = o.zip64 || entries.length > 0xffff ? 0xffff : entries.length;
  push(
    Buffer.concat([
      u32(0x06054b50),
      u16(0),
      u16(0),
      u16(count16),
      u16(count16),
      u32(o.zip64 ? MAX32 : directorySize),
      u32(o.zip64 ? MAX32 : writtenAt),
      u16(0),
    ]),
  );
  return { parts, size: offset };
}

export const bytesOf = (zip: BuiltZip) => Buffer.concat(zip.parts);

/** Deflates `size` bytes of one repeated character once, for fixtures reused across entries. */
export function deflatedFill(char: string, size: number) {
  const raw = Buffer.alloc(size, char);
  return { bytes: deflateRawSync(raw, { level: 9 }), size, crc: crc32(raw) };
}

export interface RecordingFile {
  size: number;
  read(offset: number, length: number): Promise<Uint8Array>;
  /** Every read asked of the file, in order. */
  reads: { offset: number; length: number }[];
}

/** A random-access file over a built zip that records every read (the U8 reader stand-in). */
export function fileOf(zip: BuiltZip): RecordingFile {
  const starts: number[] = [];
  let at = 0;
  for (const p of zip.parts) {
    starts.push(at);
    at += p.length;
  }
  const reads: RecordingFile['reads'] = [];
  return {
    size: zip.size,
    reads,
    async read(offset, length) {
      reads.push({ offset, length });
      if (!Number.isInteger(offset) || !Number.isInteger(length) || offset < 0 || length < 1)
        throw new Error('bad read');
      if (offset + length > zip.size) throw new Error('read past the end');
      const out = Buffer.alloc(length);
      let i = starts.findLastIndex((s) => s <= offset);
      let written = 0;
      while (written < length) {
        const part = zip.parts[i]!;
        const from = offset + written - starts[i]!;
        written += part.copy(out, written, from, Math.min(part.length, from + length - written));
        i += 1;
      }
      return out;
    },
  };
}
