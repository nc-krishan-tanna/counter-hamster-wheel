import { describe, expect, it } from 'vitest';
import { ExportRefusedError } from '../../src/contract.ts';
import { conversationDays } from '../../src/chatgpt/day.ts';
import {
  MAX_CONVERSATION_CHARS,
  readConversations,
  type ParseStats,
} from '../../src/chatgpt/export/conversations.ts';
import { chat, conversation, listParts } from './export-fixtures.ts';

const MB = 1024 * 1024;

/** Yields the parts in chunks of at most `size` bytes, as an inflating zip would. */
async function* chunked(parts: Iterable<Buffer>, size = 64 * 1024) {
  for (const part of parts)
    for (let at = 0; at < part.length; at += size) yield part.subarray(at, at + size);
}

async function collect(parts: Iterable<Buffer> | AsyncIterable<Buffer>, stats?: ParseStats) {
  const source = Symbol.asyncIterator in parts ? parts : chunked(parts);
  const out = [];
  for await (const item of readConversations(source, 'conversations.json', stats)) out.push(item);
  return out;
}

/** U13 NFR12.26, BR5.3: one conversation assembled at a time, an oversized one skipped unheld. */
describe('conversation parser', () => {
  it('assembles each top-level conversation from chunks, across multibyte splits', async () => {
    const a = chat('c-1', 'g-p-1', { title: 'Généré ✓' });
    const b = chat('c-2', null);
    const items = await collect(
      listParts([a, b]).map((p) => p),
      undefined,
    );
    expect(items).toEqual([
      { kind: 'conversation', value: a },
      { kind: 'conversation', value: b },
    ]);
    // One byte at a time still gives the same values (UTF-8 split across chunks).
    const bytes = Buffer.concat(listParts([a]));
    const one = await collect(chunked([bytes], 1));
    expect(one).toEqual([{ kind: 'conversation', value: a }]);
  });

  it('skips a 25 MB conversation as too-large without holding it, then goes on', async () => {
    const big = chat('c-big', 'g-p-1', { title: 'Generated big', text: 'y'.repeat(25 * MB) });
    const after = chat('c-after', 'g-p-1');
    const stats: ParseStats = { largestHeld: 0 };
    const items = await collect(listParts([big, after]), stats);
    expect(items).toEqual([
      { kind: 'too-large', id: 'c-big', title: 'Generated big', project: 'g-p-1' },
      { kind: 'conversation', value: after },
    ]);
    expect(stats.largestHeld).toBeLessThanOrEqual(MAX_CONVERSATION_CHARS + 64 * 1024);
  }, 60_000);

  it('skips one holding a single 200 MB string, streamed, without holding it', async () => {
    const stats: ParseStats = { largestHeld: 0 };
    async function* source() {
      yield Buffer.from('[{"id":"c-huge","title":"Generated huge","mapping":{"n":"');
      const chunk = Buffer.alloc(MB, 'z');
      for (let i = 0; i < 200; i += 1) yield chunk;
      yield Buffer.from('"}},');
      yield Buffer.from(JSON.stringify(chat('c-next', 'g-p-1')));
      yield Buffer.from(']');
    }
    const items = await collect(source(), stats);
    expect(items.map((i) => i.kind)).toEqual(['too-large', 'conversation']);
    expect(items[0]).toEqual({ kind: 'too-large', id: 'c-huge', title: 'Generated huge' });
    expect(stats.largestHeld).toBeLessThanOrEqual(MAX_CONVERSATION_CHARS + MB);
  }, 120_000);

  it('refuses a file that is not a list of conversations', async () => {
    for (const text of ['{"conversations":[]}', '"just a string"', '42']) {
      const error = await collect([Buffer.from(text)]).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ExportRefusedError);
      expect((error as ExportRefusedError).reason).toBe(
        'conversations.json is not a list of conversations',
      );
    }
  });

  it('refuses broken JSON as a damaged file', async () => {
    const error = await collect([Buffer.from('[{"id":')]).catch((e: unknown) => e);
    expect((error as ExportRefusedError).reason).toBe('the zip is damaged');
  });

  it('hands over problems: missing-id, missing-messages, unreadable-message (rest kept), empty', async () => {
    const T = Date.UTC(2026, 11, 1) / 1000;
    const msg = [{ role: 'user' as const, parts: ['Generated'], time: T }];
    const convs = [
      conversation({ id: null, messages: msg }),
      conversation({ id: 'c-a', messages: msg, noMapping: true }),
      conversation({
        id: 'c-b',
        messages: [...msg, { role: 'user', time: T + 1, raw: 42 }],
      }),
      conversation({ id: 'c-c', messages: [{ role: 'user', parts: [''], time: T }] }),
    ];
    const items = await collect(listParts(convs));
    const results = items.map((i) =>
      i.kind === 'conversation' ? conversationDays(i.value, 'project:g-p-1') : i,
    );
    expect(results.map((r) => ('problems' in r ? r.problems : r.kind))).toEqual([
      ['missing-id'],
      ['missing-messages'],
      ['unreadable-message'],
      ['empty'],
    ]);
    expect('documents' in results[2]! && results[2].documents).toHaveLength(1);
  });
});
