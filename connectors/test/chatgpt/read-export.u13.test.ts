import { describe, expect, it } from 'vitest';
import { createChatGptConnector } from '../../src/chatgpt/index.ts';
import {
  ExportRefusedError,
  type CallContext,
  type Connector,
  type ExportEntry,
} from '../../src/contract.ts';
import { chat, conversation, exportZip } from './export-fixtures.ts';
import { fileOf, type BuiltZip } from './zip-writer.ts';

const connector = createChatGptConnector() as Required<Connector>;
const fetches: unknown[] = [];
const ctx: CallContext = {
  fetch: (async (...args: unknown[]) => {
    fetches.push(args);
    throw new Error('no request is ever made');
  }) as typeof fetch,
  signal: new AbortController().signal,
};

export async function entriesOf(
  built: BuiltZip,
  mode: 'scan' | 'import',
  projectsChosen?: string[],
) {
  const out: ExportEntry[] = [];
  for await (const e of connector.readExport({ file: fileOf(built), mode, projectsChosen }, ctx))
    out.push(e);
  return out;
}

const P1 = 'g-p-0123456789abcdef1';
const P2 = 'g-p-fedcba9876543210';

/** U13 BR2.2, BR3.2, BR3.3, BR5.3, NFR6.12: what `readExport` yields in each mode. */
describe('readExport', () => {
  const sample = () =>
    exportZip(
      [
        chat('c-1', P1),
        chat('c-2', P1),
        chat('c-3', P2),
        chat('c-private', null),
        { ...chat('c-bad-project', P1), gizmo_id: 42 },
        { ...chat('c-gpt', P1), gizmo_id: 'g-0123456789' },
      ],
      { shards: 2 },
    );

  it('scan: yields each project with its count, then a summary; outside conversations only counted', async () => {
    const entries = await entriesOf(sample(), 'scan');
    expect(entries).toEqual([
      {
        type: 'project',
        scopeId: `project:${P1}`,
        label: `Project ${P1.slice(-8)}`,
        conversations: 2,
      },
      {
        type: 'project',
        scopeId: `project:${P2}`,
        label: `Project ${P2.slice(-8)}`,
        conversations: 1,
      },
      { type: 'summary', conversations: 6, outsideProjects: 3 },
    ]);
    expect(fetches).toEqual([]);
  });

  it('scan: at most 500 projects are yielded', async () => {
    const many = Array.from({ length: 501 }, (_, i) =>
      chat(`c-${i}`, `g-p-${i.toString().padStart(6, '0')}`),
    );
    const entries = await entriesOf(exportZip(many), 'scan');
    expect(entries.filter((e) => e.type === 'project')).toHaveLength(500);
  });

  it('scan: an export with no project conversation is refused', async () => {
    const run = entriesOf(exportZip([chat('c-1', null)]), 'scan');
    await expect(run).rejects.toBeInstanceOf(ExportRefusedError);
    await expect(run).rejects.toMatchObject({
      reason: 'this export has no ChatGPT project conversations',
    });
  });

  it('import: documents only for chosen projects; others counted outside; never a deletion', async () => {
    const entries = await entriesOf(sample(), 'import', [`project:${P1}`]);
    const docs = entries.filter((e) => e.type === 'document');
    expect(docs.map((d) => d.document.externalId).sort()).toEqual([
      'conv:c-1:2026-12-01',
      'conv:c-2:2026-12-01',
    ]);
    expect(docs.every((d) => d.document.scopeId === `project:${P1}`)).toBe(true);
    expect(entries.at(-1)).toEqual({ type: 'summary', conversations: 6, outsideProjects: 4 });
    expect(entries.some((e) => (e as { type: string }).type === 'delete')).toBe(false);
    expect(JSON.stringify(entries)).not.toContain('c-private');
  });

  it('import: problems carry the conversation id, title and reason; the rest goes on', async () => {
    const T = Date.UTC(2026, 11, 1) / 1000;
    const built = exportZip([
      conversation({
        id: null,
        title: 'No id here',
        project: P1,
        messages: [{ role: 'user', parts: ['x'], time: T }],
      }),
      conversation({
        id: 'c-empty',
        title: 'Nothing said',
        project: P1,
        messages: [{ role: 'user', parts: [''], time: T }],
      }),
      chat('c-ok', P1),
    ]);
    const entries = await entriesOf(built, 'import', [`project:${P1}`]);
    expect(entries.filter((e) => e.type === 'problem')).toEqual([
      { type: 'problem', title: 'No id here', reason: 'missing-id' },
      { type: 'problem', conversationId: 'c-empty', title: 'Nothing said', reason: 'empty' },
    ]);
    expect(entries.filter((e) => e.type === 'document')).toHaveLength(1);
  });

  it('import: a refused zip is refused in import mode too', async () => {
    const run = entriesOf({ parts: [Buffer.from('not a zip, generated')], size: 20 }, 'import', [
      `project:${P1}`,
    ]);
    await expect(run).rejects.toMatchObject({ reason: 'not a zip' });
  });
});
