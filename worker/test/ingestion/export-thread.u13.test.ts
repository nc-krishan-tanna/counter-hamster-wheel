import { MessageChannel } from 'node:worker_threads';
import { describe, expect, it } from 'vitest';
import type { Connector, ExportEntry, FetchedDocument } from '@ce/connectors/contract';
import { chat, exportZip } from '../../../connectors/test/chatgpt/export-fixtures.ts';
import { bytesOf } from '../../../connectors/test/chatgpt/zip-writer.ts';
import { CHATGPT_KIND } from '@ce/connectors/chatgpt/index';
import {
  PAGE_LIMITS,
  runExport,
  type FromThread,
  type ThreadInput,
} from '../../src/ingestion/export-thread.ts';

const P1 = 'g-p-0123456789abcdef1';
const P2 = 'g-p-fedcba9876543210';

/**
 * Drives `runExport` over a MessageChannel as the handler would: reads are answered with
 * transferred bytes, each page is acknowledged a little later, and the last message ends it.
 */
async function drive(
  zip: Buffer,
  input: Partial<ThreadInput>,
  o: Parameters<typeof runExport>[2] = {},
) {
  const { port1, port2 } = new MessageChannel();
  const pages: FetchedDocument[][] = [];
  const reads: { offset: number; length: number }[] = [];
  let acked = 0;
  let pageWhileWaiting = false;
  const last = new Promise<FromThread>((resolve) => {
    port1.on('message', (m: FromThread) => {
      if (m.type === 'read') {
        reads.push({ offset: m.offset, length: m.length });
        const bytes = new Uint8Array(zip.subarray(m.offset, m.offset + m.length));
        port1.postMessage({ type: 'bytes', id: m.id, bytes }, [bytes.buffer]);
        return;
      }
      if (m.type === 'page') {
        if (acked !== pages.length) pageWhileWaiting = true;
        pages.push(m.documents);
        setTimeout(() => {
          acked += 1;
          port1.postMessage({ type: 'ack' });
        }, 5);
        return;
      }
      resolve(m);
    });
  });
  const running = runExport(
    port2,
    {
      kindId: CHATGPT_KIND,
      mode: 'import',
      projectsChosen: [`project:${P1}`],
      size: zip.length,
      testConnector: false,
      ...input,
    },
    o,
  );
  const end = await last;
  await running;
  port1.close();
  return { end, pages, reads, pageWhileWaiting };
}

/** A connector that yields the given entries (for the page limits). */
const scripted = (entries: ExportEntry[]): Connector =>
  ({
    manifest: { kindId: 'scripted' },
    async *readExport() {
      yield* entries;
    },
  }) as unknown as Connector;

const docEntry = (n: number, text: string): ExportEntry => ({
  type: 'document',
  document: {
    externalId: `conversation:c-${n}:2026-12-01`,
    kind: 'transcript',
    title: `Generated day ${n}`,
    sourceTimestamp: '2026-12-01T10:00:00.000Z',
    text,
    scopeId: `project:${P1}`,
  },
});

/** U13 NFR4.15, NFR5.35: the import thread reads by range through its parent and pages. */
describe('runExport', () => {
  it('import: reads through the parent, posts the chosen project documents, ends with done', async () => {
    const zip = bytesOf(
      exportZip([chat('c-1', P1), chat('c-2', P1), chat('c-3', P2), chat('c-4', null)]),
    );
    const { end, pages, reads } = await drive(zip, {});
    expect(reads.length).toBeGreaterThan(0);
    for (const r of reads) expect(r.offset + r.length).toBeLessThanOrEqual(zip.length);
    expect(pages.flat().map((d) => d.externalId)).toEqual([
      'conv:c-1:2026-12-01',
      'conv:c-2:2026-12-01',
    ]);
    expect(pages.flat().every((d) => (d as { scopeId?: string }).scopeId === `project:${P1}`)).toBe(
      true,
    );
    expect(end).toEqual({
      type: 'done',
      projects: [],
      summary: { conversations: 4, outsideProjects: 2 },
      problems: [],
      moreProblems: 0,
    });
  });

  it('scan: ends with the projects found', async () => {
    const zip = bytesOf(exportZip([chat('c-1', P1), chat('c-2', P2), chat('c-3', P1)]));
    const { end, pages } = await drive(zip, { mode: 'scan', projectsChosen: [] });
    expect(pages).toEqual([]);
    expect(end).toMatchObject({
      type: 'done',
      projects: [
        { scopeId: `project:${P1}`, conversations: 2 },
        { scopeId: `project:${P2}`, conversations: 1 },
      ],
      summary: { conversations: 3, outsideProjects: 0 },
    });
  });

  it('a refused export ends with the fixed reason only', async () => {
    const zip = Buffer.from('this is not a zip at all, U13-MARKER-DO-NOT-LEAK');
    const { end } = await drive(zip, {});
    expect(end).toEqual({ type: 'refused', reason: 'not a zip' });
  });

  it('one page in flight: the next page waits for the ack; a page closes at 100 documents', async () => {
    const entries = Array.from({ length: 250 }, (_, i) => docEntry(i, `text ${i}`));
    const { pages, pageWhileWaiting } = await drive(
      Buffer.alloc(0),
      { kindId: 'scripted' },
      { connectors: [scripted(entries)] },
    );
    expect(pages.map((p) => p.length)).toEqual([100, 100, 50]);
    expect(pageWhileWaiting).toBe(false);
    expect(PAGE_LIMITS).toEqual({
      maxDocuments: 100,
      maxTextChars: 10 * 1024 * 1024,
      maxJsonBytes: 30 * 1024 * 1024,
    });
  });

  it('a page closes at the text limit and at the serialised-JSON limit', async () => {
    const byText = await drive(
      Buffer.alloc(0),
      { kindId: 'scripted' },
      {
        connectors: [scripted([docEntry(1, 'a'.repeat(60)), docEntry(2, 'b'.repeat(60))])],
        limits: { maxTextChars: 100 },
      },
    );
    expect(byText.pages.map((p) => p.length)).toEqual([1, 1]);
    // Each quote doubles when serialised: 40 characters, 82 bytes of JSON.
    const byJson = await drive(
      Buffer.alloc(0),
      { kindId: 'scripted' },
      {
        connectors: [scripted([docEntry(1, '"'.repeat(40)), docEntry(2, '"'.repeat(40))])],
        limits: { maxJsonBytes: 100 },
      },
    );
    expect(byJson.pages.map((p) => p.length)).toEqual([1, 1]);
  });

  it('a document over the serialised-JSON limit alone is too-large, never posted', async () => {
    const { pages, end } = await drive(
      Buffer.alloc(0),
      { kindId: 'scripted' },
      {
        connectors: [
          scripted([
            docEntry(1, 'x'.repeat(200)),
            docEntry(2, 'small'),
            { type: 'problem', conversationId: 'c-9', reason: 'empty' },
            { type: 'summary', conversations: 3, outsideProjects: 0 },
          ]),
        ],
        limits: { maxJsonBytes: 100 },
      },
    );
    expect(pages.flat().map((d) => d.externalId)).toEqual(['conversation:c-2:2026-12-01']);
    expect(end).toEqual({
      type: 'done',
      projects: [],
      summary: { conversations: 3, outsideProjects: 0 },
      problems: [
        { title: 'Generated day 1', reason: 'too-large' },
        { conversationId: 'c-9', reason: 'empty' },
      ],
      moreProblems: 0,
    });
  });

  it('keeps the first 1000 problems and counts the rest', async () => {
    const problems: ExportEntry[] = Array.from({ length: 1003 }, (_, i) => ({
      type: 'problem',
      conversationId: `c-${i}`,
      reason: 'empty',
    }));
    const { end } = await drive(
      Buffer.alloc(0),
      { kindId: 'scripted' },
      { connectors: [scripted(problems)] },
    );
    expect(end).toMatchObject({ type: 'done', moreProblems: 3 });
    expect((end as { problems: unknown[] }).problems).toHaveLength(1000);
  });

  it('an unknown kind or an unexpected error ends with error, carrying no content', async () => {
    const unknown = await drive(Buffer.alloc(0), { kindId: 'nobody' }, { connectors: [] });
    expect(unknown.end).toEqual({ type: 'error' });
    const throwing = {
      manifest: { kindId: 'scripted' },
      async *readExport() {
        throw new Error('U13-MARKER-DO-NOT-LEAK');
      },
    } as unknown as Connector;
    const failed = await drive(Buffer.alloc(0), { kindId: 'scripted' }, { connectors: [throwing] });
    expect(failed.end).toEqual({ type: 'error' });
  });
});
