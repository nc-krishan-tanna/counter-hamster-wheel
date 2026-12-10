import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createChatGptConnector } from '../../src/chatgpt/index.ts';
import type { CallContext, Connector, ExportEntry } from '../../src/contract.ts';
import { CONTENT_MARKER, PATH_MARKER, chat, conversation, exportZip } from './export-fixtures.ts';
import { fileOf, writeZip } from './zip-writer.ts';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SRC = fileURLToPath(new URL('../../src/chatgpt/', import.meta.url));
const connector = createChatGptConnector() as Required<Connector>;
const P = 'g-p-generatedmarker1';
const T = Date.UTC(2026, 11, 1) / 1000;

function recordingCtx() {
  const calls: unknown[] = [];
  const ctx: CallContext = {
    fetch: (async (...args: unknown[]) => {
      calls.push(args);
      throw new Error('no request');
    }) as typeof fetch,
    signal: new AbortController().signal,
  };
  return { ctx, calls };
}

async function settle(run: () => AsyncIterable<ExportEntry> | Promise<unknown>) {
  const entries: ExportEntry[] = [];
  try {
    const r = run();
    if (Symbol.asyncIterator in (r as object))
      for await (const e of r as AsyncIterable<ExportEntry>) entries.push(e);
    else await r;
    return { entries, error: undefined };
  } catch (error) {
    return { entries, error: error as Error };
  }
}

/** U13 NFR5.33, NFR6.11, BR7.2: no network of its own, no disk, no content outside documents. */
describe('ChatGPT connector guards', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('every operation passes with the global fetch throwing, and ctx.fetch records nothing', async () => {
    const global = vi.fn(() => {
      throw new Error('the global fetch is never used');
    });
    vi.stubGlobal('fetch', global);
    const { ctx, calls } = recordingCtx();
    const file = fileOf(exportZip([chat('c-1', P)]));
    const results = [
      await settle(() => connector.testConnection({}, ctx)),
      await settle(() => connector.describeScopes({}, ctx)),
      await settle(() =>
        connector.listChanges({ credentials: {}, scopes: [], cursor: null, pageSize: 10 }, ctx),
      ),
      await settle(() => connector.readExport({ file, mode: 'scan' }, ctx)),
      await settle(() =>
        connector.readExport({ file, mode: 'import', projectsChosen: [`project:${P}`] }, ctx),
      ),
    ];
    expect(results.map((r) => r.error)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    expect(global).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it('ESLint refuses a global fetch, node:fs and an openai import in ChatGPT connector code', async () => {
    const eslint = new ESLint({ cwd: ROOT });
    const lint = async (code: string) => {
      const [result] = await eslint.lintText(code, { filePath: `${SRC}planted.ts` });
      return result!.messages.map((m) => m.ruleId);
    };
    expect(await lint("export const x = () => fetch('https://example.invalid');\n")).toContain(
      'no-restricted-globals',
    );
    expect(
      await lint("import { readFileSync } from 'node:fs';\nexport const x = readFileSync;\n"),
    ).toContain('no-restricted-imports');
    expect(await lint("import OpenAI from 'openai';\nexport const x = OpenAI;\n")).toContain(
      'no-restricted-imports',
    );
    expect(await lint('export const x = 1;\n')).toEqual([]);
  });

  it('a marker in titles, messages and entry names appears in no error or reason; titles only in the problem title', async () => {
    const marked = (id: string | null, o: Partial<Parameters<typeof conversation>[0]> = {}) =>
      conversation({
        id,
        title: `Title ${CONTENT_MARKER}`,
        project: P,
        messages: [{ role: 'user', parts: [`Message ${CONTENT_MARKER}`], time: T }],
        ...o,
      });
    const exports = [
      exportZip([
        marked(null),
        marked('c-empty', { messages: [{ role: 'user', parts: [' '], time: T }] }),
        marked('c-unreadable', {
          messages: [
            { role: 'user', parts: [`Kept ${CONTENT_MARKER}`], time: T },
            { role: 'user', time: T, raw: `raw ${CONTENT_MARKER}` },
          ],
        }),
        marked('c-ok'),
        // A malformed project field (an id never holds spaces): counted outside, never shown.
        marked('c-outside', { project: `g-p- ${CONTENT_MARKER}` }),
      ]),
      writeZip([{ name: `${PATH_MARKER}/conversations.json`, data: Buffer.from('[]') }]),
      writeZip([{ name: 'conversations.json', data: Buffer.from(`{"${CONTENT_MARKER}":1}`) }]),
      writeZip([
        { name: 'conversations.json', data: Buffer.from(`[{"title":"${CONTENT_MARKER}"`) },
      ]),
    ];
    const { ctx } = recordingCtx();
    for (const built of exports)
      for (const mode of ['scan', 'import'] as const) {
        const { entries, error } = await settle(() =>
          connector.readExport(
            { file: fileOf(built), mode, projectsChosen: [`project:${P}`] },
            ctx,
          ),
        );
        if (error) {
          expect(error.message).not.toContain(CONTENT_MARKER);
          expect(error.message).not.toContain(PATH_MARKER);
          expect(String(error.stack)).not.toContain(CONTENT_MARKER);
        }
        for (const e of entries) {
          if (e.type === 'document') continue;
          const { title, ...rest } = e as { title?: string };
          expect(JSON.stringify(rest)).not.toContain(CONTENT_MARKER);
          expect(JSON.stringify(rest)).not.toContain(PATH_MARKER);
          if (title !== undefined) expect(e.type).toBe('problem');
        }
      }
  });
});
