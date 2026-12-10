/**
 * U13 NFR12.25: ranged reads over the stored export through one read-ahead window, and the
 * random-access reader yauzl reads it through. Nothing is ever written to disk.
 */
import { Readable } from 'node:stream';
import yauzl from 'yauzl';
import type { ExportFile } from '../../contract.ts';

const MB = 1024 * 1024;
/** The read-ahead window: one fetch serves every read inside it. */
export const WINDOW = MB;
/** No single read of the stored object is larger than this. */
export const MAX_READ = 8 * MB;

export class WindowReader {
  readonly size: number;
  readonly #file: ExportFile;
  #start = 0;
  #bytes: Uint8Array = new Uint8Array(0);

  constructor(file: ExportFile) {
    this.#file = file;
    this.size = file.size;
  }

  /** Exactly `length` bytes from `offset`. */
  async read(offset: number, length: number): Promise<Uint8Array> {
    if (length > MAX_READ) throw new RangeError('a read over 8 MB is refused');
    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 1)
      throw new RangeError('bad range');
    if (offset + length > this.size) throw new RangeError('range past the end of the export');
    const from = offset - this.#start;
    if (from < 0 || from + length > this.#bytes.length) {
      const fetch = Math.min(Math.max(length, WINDOW), this.size - offset);
      const bytes = await this.#file.read(offset, fetch);
      if (bytes.length !== fetch) throw new RangeError('short read of the export');
      this.#start = offset;
      this.#bytes = bytes;
      return bytes.subarray(0, length);
    }
    return this.#bytes.subarray(from, from + length);
  }
}

/** yauzl's view of the export: any range, streamed in window-sized steps. */
export class ExportRandomAccessReader extends yauzl.RandomAccessReader {
  readonly #reader: WindowReader;

  constructor(reader: WindowReader) {
    super();
    this.#reader = reader;
  }

  override _readStreamForRange(start: number, end: number): Readable {
    const reader = this.#reader;
    return Readable.from(
      (async function* () {
        for (let at = start; at < end;) {
          const length = Math.min(WINDOW, end - at);
          // A copy: the window's bytes are reused by the next fetch.
          yield Buffer.from(await reader.read(at, length));
          at += length;
        }
      })(),
      { objectMode: false },
    );
  }

  /** yauzl's small header reads, copied straight from the window (no stream per read). */
  override read(
    buffer: Buffer,
    offset: number,
    length: number,
    position: number,
    callback: (err: Error | null) => void,
  ) {
    if (length === 0) return void setImmediate(() => callback(null));
    this.#reader.read(position, length).then(
      (bytes) => {
        buffer.set(bytes, offset);
        callback(null);
      },
      (error: Error) => callback(error),
    );
  }
}
