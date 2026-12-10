import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { conversationDays } from '../../src/chatgpt/day.ts';
import { fetchedDocumentSchema, MAX_TEXT_CHARS } from '../../src/contract.ts';
import { conversation } from './export-fixtures.ts';

const T = Date.UTC(2026, 11, 1, 10, 0, 0) / 1000;
const DAY = 86_400;
const PROJECT = 'project:g-p-generated01';
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

/** U13 BR4.1, BR4.2: one document per conversation per UTC day, built the canonical way. */
describe('conversation days', () => {
  it('walks only the current branch, skips root and system nodes, and builds the fields', () => {
    const c = conversation({
      id: 'conv-generated-1',
      title: 'Generated planning chat',
      project: 'g-p-generated01',
      messages: [
        { role: 'user', parts: ['Generated question one'], time: T + 0.75 },
        { role: 'assistant', parts: ['Generated answer one'], time: T + 30 },
      ],
      abandoned: [{ role: 'assistant', parts: ['Regenerated answer never kept'], time: T + 20 }],
    });
    const r = conversationDays(c, PROJECT);
    expect(r.problems).toEqual([]);
    expect(r.documents).toHaveLength(1);
    const d = r.documents[0]!;
    expect(d).toEqual({
      externalId: 'conv:conv-generated-1:2026-12-01',
      scopeId: PROJECT,
      kind: 'transcript',
      title: 'Generated planning chat (2026-12-01)',
      url: 'https://chatgpt.com/c/conv-generated-1',
      sourceTimestamp: '2026-12-01T10:00:30.000Z',
      text: 'User: Generated question one\nChatGPT: Generated answer one',
    });
    expect(fetchedDocumentSchema.safeParse({ ...d, scopeId: undefined }).success).toBe(false);
    const fetched: Partial<typeof d> = { ...d };
    delete fetched.scopeId;
    expect(fetchedDocumentSchema.parse(fetched)).toBeTruthy();
  });

  it('splits by UTC day, orders by time then id, and marks images and files', () => {
    const c = conversation({
      id: 'conv-generated-2',
      title: null,
      project: 'g-p-generated01',
      messages: [
        { role: 'user', parts: ['Late on day one'], time: T + 13 * 3600 + 59 * 60, id: 'b' },
        {
          role: 'assistant',
          parts: ['Same second, earlier id'],
          time: T + 13 * 3600 + 59 * 60,
          id: 'a',
        },
        {
          role: 'user',
          parts: [
            { content_type: 'image_asset_pointer', asset_pointer: 'file-service://x' },
            'See',
          ],
          time: T + DAY,
          attachments: [{ name: 'generated-notes.pdf' }],
        },
      ],
    });
    const r = conversationDays(c, PROJECT);
    expect(r.documents.map((d) => [d.externalId, d.title, d.text])).toEqual([
      [
        'conv:conv-generated-2:2026-12-01',
        'Untitled conversation (2026-12-01)',
        'ChatGPT: Same second, earlier id\nUser: Late on day one',
      ],
      [
        'conv:conv-generated-2:2026-12-02',
        'Untitled conversation (2026-12-02)',
        'User: [image]\nSee\n[file: generated-notes.pdf]',
      ],
    ]);
  });

  it('drops a user or assistant message without a time as bad-time, once per conversation', () => {
    const c = conversation({
      id: 'conv-generated-3',
      project: 'g-p-generated01',
      messages: [
        { role: 'user', parts: ['No time'], time: null },
        { role: 'assistant', parts: ['Also no time'], time: null },
        { role: 'user', parts: ['Kept'], time: T },
        { role: 'tool', parts: ['Tool output is not kept'], time: T + 1 },
      ],
    });
    const r = conversationDays(c, PROJECT);
    expect(r.problems).toEqual(['bad-time']);
    expect(r.documents.map((d) => d.text)).toEqual(['User: Kept']);
  });

  it('drops a message whose time is beyond any real date as bad-time, without throwing', () => {
    const c = conversation({
      id: 'conv-generated-3b',
      project: 'g-p-generated01',
      messages: [
        { role: 'user', parts: ['Far future'], time: 1e14 },
        { role: 'user', parts: ['Kept'], time: T },
      ],
    });
    const r = conversationDays(c, PROJECT);
    expect(r.problems).toEqual(['bad-time']);
    expect(r.documents.map((d) => d.text)).toEqual(['User: Kept']);
  });

  it('normalises line endings, trailing spaces, NFC and control characters', () => {
    const c = conversation({
      id: 'conv-generated-4',
      project: 'g-p-generated01',
      messages: [{ role: 'user', parts: ['Line one  \r\nCafé\u0007 \tend\rlast\t '], time: T }],
    });
    expect(conversationDays(c, PROJECT).documents[0]!.text).toBe(
      'User: Line one\nCafé \tend\nlast',
    );
  });

  it('cuts a day over 5,000,000 characters and ends it with [cut]', () => {
    const c = conversation({
      id: 'conv-generated-5',
      project: 'g-p-generated01',
      messages: [{ role: 'user', parts: ['x'.repeat(MAX_TEXT_CHARS + 10)], time: T }],
    });
    const text = conversationDays(c, PROJECT).documents[0]!.text;
    expect(text).toHaveLength(MAX_TEXT_CHARS);
    expect(text.endsWith('[cut]')).toBe(true);
  });

  it('records missing-id, missing-messages, unreadable-message and empty', () => {
    const msg = [{ role: 'user' as const, parts: ['Generated'], time: T }];
    expect(conversationDays(conversation({ id: null, messages: msg }), PROJECT).problems).toEqual([
      'missing-id',
    ]);
    expect(
      conversationDays(conversation({ id: 'bad id!', messages: msg }), PROJECT).problems,
    ).toEqual(['missing-id']);
    expect(
      conversationDays(conversation({ id: 'c6', messages: msg, noMapping: true }), PROJECT)
        .problems,
    ).toEqual(['missing-messages']);
    expect(
      conversationDays(conversation({ id: 'c7', messages: msg, noCurrentNode: true }), PROJECT)
        .problems,
    ).toEqual(['missing-messages']);
    const unreadable = conversationDays(
      conversation({
        id: 'c8',
        messages: [...msg, { role: 'user', time: T + 5, raw: 'not a message' }],
      }),
      PROJECT,
    );
    expect(unreadable.problems).toEqual(['unreadable-message']);
    expect(unreadable.documents.map((d) => d.text)).toEqual(['User: Generated']);
    expect(
      conversationDays(
        conversation({ id: 'c9', messages: [{ role: 'user', parts: ['  '], time: T }] }),
        PROJECT,
      ),
    ).toEqual({ documents: [], problems: ['empty'] });
  });

  it('gives the same text and hash every time for the same conversation', () => {
    const c = conversation({
      id: 'conv-generated-10',
      project: 'g-p-generated01',
      messages: [
        { role: 'user', parts: ['Stable question'], time: T },
        { role: 'assistant', parts: ['Stable answer'], time: T + 2 },
      ],
    });
    const a = conversationDays(structuredClone(c), PROJECT).documents[0]!.text;
    const b = conversationDays(JSON.parse(JSON.stringify(c)), PROJECT).documents[0]!.text;
    expect(sha(a)).toBe(sha(b));
  });
});
