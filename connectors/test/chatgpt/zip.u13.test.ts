import { describe, expect, it } from 'vitest';
import { ExportRefusedError } from '../../src/contract.ts';
import { MAX_READ, WINDOW, WindowReader } from '../../src/chatgpt/export/reader.ts';
import { openExport, REFUSED, type ExportZip } from '../../src/chatgpt/export/zip.ts';
import { chat, exportZip } from './export-fixtures.ts';
import {
  bytesOf,
  deflatedFill,
  fileOf,
  writeZip,
  type BuiltZip,
  type ZipEntrySpec,
} from './zip-writer.ts';

const MB = 1024 * 1024;
const json = (s: string) => Buffer.from(s);

/** Reads every picked file to the end and returns its text (small fixtures) or byte count. */
async function drain(zip: ExportZip, keep = true) {
  const out: Record<string, string | number> = {};
  for (const name of zip.shards) {
    const parts: Buffer[] = [];
    let n = 0;
    for await (const chunk of await zip.open(name)) {
      n += (chunk as Buffer).length;
      if (keep) parts.push(chunk as Buffer);
    }
    out[name] = keep ? Buffer.concat(parts).toString('utf8') : n;
  }
  return out;
}

async function refusal(built: BuiltZip, read = false) {
  try {
    const zip = await openExport(fileOf(built));
    if (read) await drain(zip, false);
  } catch (error) {
    if (error instanceof ExportRefusedError) return error.reason;
    throw error;
  }
  return 'accepted';
}

const conv = (name = 'conversations.json'): ZipEntrySpec => ({ name, data: json('[]') });

/** U13 NFR5.35, BR5.2, BR7.2: the zip checks, in order, on synthetic zips built here. */
describe('export zip checks', () => {
  it('refuses a file that is not a zip', async () => {
    expect(await refusal({ parts: [json('Generated text, not a zip at all.')], size: 33 })).toBe(
      REFUSED.notZip,
    );
    expect(await refusal({ parts: [Buffer.alloc(10)], size: 10 })).toBe(REFUSED.notZip);
  });

  it('refuses 100,001 entries before reading any entry', async () => {
    const entries = Array.from({ length: 100_001 }, (_, i) => ({ name: `f${i}` }));
    const built = writeZip(entries, { zip64: true });
    const file = fileOf(built);
    await expect(openExport(file)).rejects.toMatchObject({ reason: REFUSED.tooLarge });
    // Only the end records were read: nothing near the start of the file.
    expect(file.reads.every((r) => r.offset > built.size - 2 * MB)).toBe(true);
  }, 60_000);

  it('refuses a 17 MB central directory', async () => {
    const comment = Buffer.alloc(65_535, 'c');
    const entries = Array.from({ length: 260 }, (_, i) => ({ name: `f${i}`, comment }));
    expect(await refusal(writeZip([conv(), ...entries]))).toBe(REFUSED.tooLarge);
  });

  it('refuses a directory lying outside the file', async () => {
    expect(await refusal(writeZip([conv()], { directoryOffsetOverride: 10_000 }))).toBe(
      REFUSED.damaged,
    );
  });

  it('refuses an export with no conversations.json', async () => {
    expect(await refusal(writeZip([{ name: 'user.json', data: json('{}') }]))).toBe(
      REFUSED.noConversations,
    );
  });

  it('refuses 1,001 shard files', async () => {
    const shards = Array.from({ length: 1_001 }, (_, i) =>
      conv(`conversations-${i.toString().padStart(3, '0')}.json`),
    );
    expect(await refusal(writeZip(shards))).toBe(REFUSED.tooLarge);
  });

  it('refuses a duplicate conversations.json', async () => {
    expect(await refusal(writeZip([conv(), conv()]))).toBe(REFUSED.duplicate);
  });

  it('refuses an encrypted entry and method 12', async () => {
    // Deflated: a stored encrypted entry would also need the 12-byte encryption header.
    expect(await refusal(writeZip([{ ...conv(), method: 8, encrypted: true }]))).toBe(
      REFUSED.method,
    );
    expect(await refusal(writeZip([{ ...conv(), method: 12 }]))).toBe(REFUSED.method);
  });

  it('refuses a picked entry pointing past the end of the file', async () => {
    expect(await refusal(writeZip([{ ...conv(), offsetOverride: 50_000 }]))).toBe(REFUSED.damaged);
  });

  it('refuses two picked entries overlapping the same data', async () => {
    const built = writeZip([
      conv('conversations-000.json'),
      { ...conv('conversations-001.json'), offsetOverride: 0 },
    ]);
    expect(await refusal(built)).toBe(REFUSED.damaged);
  });

  it('refuses a bomb past 100 times max(stored, 1 MB) while inflating', async () => {
    const bomb = deflatedFill('a', 101 * MB);
    expect(await refusal(writeZip([{ name: 'conversations.json', deflated: bomb }]), true)).toBe(
      REFUSED.tooLarge,
    );
  }, 30_000);

  it('refuses a header understating sizes', async () => {
    const lying = {
      ...conv(),
      data: json(`[${'1,'.repeat(5000)}1]`),
      method: 8,
      declaredUncompressed: 100,
    };
    expect(await refusal(writeZip([lying]), true)).toBe(REFUSED.damaged);
  });

  it('refuses past 2 GB inflated across shards', async () => {
    const fill = deflatedFill('a', 100 * MB);
    const shards = Array.from({ length: 21 }, (_, i) => ({
      name: `conversations-${i.toString().padStart(3, '0')}.json`,
      deflated: fill,
    }));
    expect(await refusal(writeZip(shards), true)).toBe(REFUSED.tooLarge);
  }, 120_000);

  it('ignores ../conversations.json, CONVERSATIONS.JSON and a nested zip', async () => {
    const nested = bytesOf(writeZip([{ name: 'conversations.json', data: json('["nested"]') }]));
    const zip = await openExport(
      fileOf(
        writeZip([
          { name: '../conversations.json', data: json('["escaped"]') },
          { name: 'CONVERSATIONS.JSON', data: json('["shouting"]') },
          { name: 'nested.zip', data: nested },
          { name: 'dir/conversations.json', data: json('["nested dir"]') },
          { name: 'conversations.json', data: json('["real"]') },
        ]),
      ),
    );
    expect(zip.shards).toEqual(['conversations.json']);
    expect(await drain(zip)).toEqual({ 'conversations.json': '["real"]' });
  });

  it('accepts a Zip64 export within limits', async () => {
    const zip = await openExport(fileOf(exportZip([chat('c1', 'g-p-1')], { zip64: true })));
    expect(JSON.parse((await drain(zip))['conversations.json'] as string)).toHaveLength(1);
  });

  it('reads a sharded export in name order, stored or deflated', async () => {
    const built = writeZip([
      { name: 'conversations-002.json', data: json('[2]'), method: 8 },
      { name: 'conversations-000.json', data: json('[0]') },
      { name: 'conversations-001.json', data: json('[1]'), method: 8 },
    ]);
    const zip = await openExport(fileOf(built));
    expect(zip.shards).toEqual([
      'conversations-000.json',
      'conversations-001.json',
      'conversations-002.json',
    ]);
    expect(Object.values(await drain(zip))).toEqual(['[0]', '[1]', '[2]']);
  });
});

/** U13 NFR12.25: the read-ahead window over the stored object. */
describe('export reader', () => {
  const big = (size: number) => fileOf({ parts: [Buffer.alloc(size, 7)], size });

  it('serves reads inside its 1 MB window with no fetch and fetches max(length, 1 MB) otherwise', async () => {
    expect(WINDOW).toBe(MB);
    const file = big(3 * MB);
    const r = new WindowReader(file);
    expect((await r.read(10, 100)).length).toBe(100);
    expect(await r.read(500, 1000)).toHaveLength(1000);
    expect(file.reads).toEqual([{ offset: 10, length: MB }]);
    await r.read(2.5 * MB, 10);
    expect(file.reads.at(-1)).toEqual({ offset: 2.5 * MB, length: 0.5 * MB });
    await r.read(0, 2 * MB);
    expect(file.reads.at(-1)).toEqual({ offset: 0, length: 2 * MB });
    await expect(r.read(3 * MB - 5, 10)).rejects.toThrow(/range/);
  });

  it('refuses a read over 8 MB', async () => {
    expect(MAX_READ).toBe(8 * MB);
    await expect(new WindowReader(big(10 * MB)).read(0, 8 * MB + 1)).rejects.toThrow(/8 MB/);
  });

  it('takes at most 1,250 fetches for one pass over a 200 MB export', async () => {
    const chunk = Buffer.alloc(MB, 'x');
    const built = writeZip([
      { name: 'conversations.json', data: Array.from({ length: 200 }, () => chunk) },
    ]);
    const file = fileOf(built);
    const zip = await openExport(file);
    expect(await drain(zip, false)).toEqual({ 'conversations.json': 200 * MB });
    expect(file.reads.length).toBeLessThanOrEqual(1_250);
    expect(Math.max(...file.reads.map((r) => r.length))).toBeLessThanOrEqual(8 * MB);
  }, 60_000);
});
