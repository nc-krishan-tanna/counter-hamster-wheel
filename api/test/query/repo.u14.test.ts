import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  appendMessages,
  deleteConversations,
  expiredConversations,
  getAskSettings,
  getLifeSummary,
  insertConversation,
  listConversations,
  messagesOf,
  openConversation,
  saveAskSettings,
  saveLifeSummary,
} from '../../src/query/repo.ts';
import { kgFixture, type KgFixture } from '../kg-fixture.ts';

const T0 = new Date('2026-12-10T10:00:00.000Z');
const DAY = 86_400_000;
const at = (days: number) => new Date(T0.getTime() + days * DAY);

/** U14 plan Step 9 (entities.md; BR5.2, BR6.1, BR6.2, BR7.4; NFR6.2, NFR14.1): the U14 store. */
describe('knowledge query repository', () => {
  let f: KgFixture;
  let me: string;
  let other: string;

  beforeAll(async () => {
    f = await kgFixture();
    me = f.s.acme.contributorId ?? f.s.acme.ownerId;
    other = f.s.acme.ownerId;
  });
  afterAll(() => f.close());
  beforeEach(async () => {
    await f.su('DELETE FROM conversations');
    await f.su('DELETE FROM ask_settings');
    await f.su('DELETE FROM life_summaries');
  });

  const start = (userId = me, now = T0, org: 'acme' | 'globex' = 'acme') =>
    f.inOrg(org, (trx) => insertConversation(trx, { userId, title: 'First question', now }));

  it('creates a conversation its owner can open; another user, organisation or an expired one is missing', async () => {
    const c = await start();
    expect(c).toMatchObject({ title: 'First question', expiresAt: at(7) });
    const open = (userId: string, now: Date, org: 'acme' | 'globex' = 'acme') =>
      f.inOrg(org, (trx) => openConversation(trx, c.conversationId, userId, now));
    expect((await open(me, at(1)))?.conversationId).toBe(c.conversationId);
    expect(await open(other, at(1))).toBeUndefined();
    expect(await open(me, at(1), 'globex')).toBeUndefined();
    // Past lastMessageAt plus 7 days: gone at once, before any job runs (NFR6.2).
    expect(await open(me, at(7))).toBeUndefined();
  });

  it('a shorter retention applies at once to existing conversations', async () => {
    const c = await start();
    await f.inOrg('acme', (trx) => saveAskSettings(trx, { days: 2, userId: other, now: T0 }));
    expect(
      await f.inOrg('acme', (trx) => openConversation(trx, c.conversationId, me, at(3))),
    ).toBeUndefined();
  });

  it('appends messages in position order and moves lastMessageAt', async () => {
    const c = await start();
    await f.inOrg('acme', (trx) =>
      appendMessages(
        trx,
        c.conversationId,
        [
          { author: 'person', kind: 'question', text: 'Q1' },
          { author: 'engine', kind: 'answer', text: 'A1', citations: [], citationsDropped: 0 },
        ],
        at(1),
      ),
    );
    const added = await f.inOrg('acme', (trx) =>
      appendMessages(
        trx,
        c.conversationId,
        [{ author: 'person', kind: 'question', text: 'Q2' }],
        at(2),
      ),
    );
    expect(added.map((m) => m.position)).toEqual([3]);
    const all = await f.inOrg('acme', (trx) => messagesOf(trx, c.conversationId));
    expect(all.map((m) => [m.position, m.text])).toEqual([
      [1, 'Q1'],
      [2, 'A1'],
      [3, 'Q2'],
    ]);
    expect(all[1]).toMatchObject({ citations: [], citationsDropped: 0 });
    const reopened = await f.inOrg('acme', (trx) =>
      openConversation(trx, c.conversationId, me, at(8)),
    );
    expect(reopened?.lastMessageAt).toEqual(at(2));
  });

  it('lists my live conversations newest first, cursor-paged', async () => {
    const first = await start(me, at(0));
    const second = await start(me, at(1));
    const third = await start(me, at(2));
    await start(other, at(2));
    const p1 = await f.inOrg('acme', (trx) => listConversations(trx, me, at(3), { limit: 2 }));
    expect(p1.conversations.map((c) => c.conversationId)).toEqual([
      third.conversationId,
      second.conversationId,
    ]);
    expect(p1.nextCursor).not.toBeNull();
    const p2 = await f.inOrg('acme', (trx) =>
      listConversations(trx, me, at(3), { limit: 2, cursor: p1.nextCursor! }),
    );
    expect(p2.conversations.map((c) => c.conversationId)).toEqual([first.conversationId]);
    expect(p2.nextCursor).toBeNull();
    // At day 8 the first has expired; the list never shows it.
    const later = await f.inOrg('acme', (trx) => listConversations(trx, me, at(8), {}));
    expect(later.conversations.map((c) => c.conversationId)).not.toContain(first.conversationId);
  });

  it('retention defaults to 7 with no row, and is saved with who and when', async () => {
    expect(await f.inOrg('acme', (trx) => getAskSettings(trx))).toEqual({
      conversationRetentionDays: 7,
      updatedBy: null,
      updatedAt: null,
    });
    await f.inOrg('acme', (trx) => saveAskSettings(trx, { days: 30, userId: other, now: T0 }));
    expect(await f.inOrg('acme', (trx) => getAskSettings(trx))).toEqual({
      conversationRetentionDays: 30,
      updatedBy: other,
      updatedAt: T0,
    });
    expect((await f.inOrg('globex', (trx) => getAskSettings(trx))).conversationRetentionDays).toBe(
      7,
    );
  });

  it('stores a life summary per item and replaces it', async () => {
    const item = await f.item('acme');
    const save = (mark: string, overview: string) =>
      f.inOrg('acme', (trx) =>
        saveLifeSummary(trx, {
          itemId: item.itemId,
          historyMark: mark,
          overview,
          entries: [],
          generatedAt: T0,
        }),
      );
    await save('m1', 'First');
    await save('m2', 'Second');
    expect(await f.inOrg('acme', (trx) => getLifeSummary(trx, item.itemId))).toMatchObject({
      historyMark: 'm2',
      overview: 'Second',
      entries: [],
    });
    expect(await f.inOrg('globex', (trx) => getLifeSummary(trx, item.itemId))).toBeUndefined();
  });

  it("selects one organisation's expired conversations in batches of 200, with the drafts they made", async () => {
    const draftId = randomUUID();
    const old = await start(me, at(0));
    await f.inOrg('acme', (trx) =>
      appendMessages(
        trx,
        old.conversationId,
        [{ author: 'engine', kind: 'draft-ready', text: 'Draft made', draftId }],
        at(0),
      ),
    );
    await start(me, at(5));
    await start(f.s.globex.ownerId, at(0), 'globex');
    const rows = Array.from(
      { length: 205 },
      () => `('${f.s.acme.organisationId}', '${me}', '${at(-1).toISOString()}')`,
    );
    await f.su(
      `INSERT INTO conversations (organisation_id, user_id, last_message_at) VALUES ${rows.join(',')}`,
    );
    const batch = await f.inOrg('acme', (trx) => expiredConversations(trx, at(8)));
    expect(batch).toHaveLength(200);
    const all = await f.inOrg('acme', async (trx) => {
      let deleted = 0;
      const drafts: string[] = [];
      for (;;) {
        const b = await expiredConversations(trx, at(8));
        if (b.length === 0) break;
        drafts.push(...b.flatMap((c) => c.draftIds));
        deleted += await deleteConversations(
          trx,
          b.map((c) => c.conversationId),
        );
      }
      return { deleted, drafts };
    });
    expect(all).toEqual({ deleted: 206, drafts: [draftId] });
    const left = await f.su(`SELECT organisation_id FROM conversations`);
    expect(left.rows).toHaveLength(2);
  });
});
