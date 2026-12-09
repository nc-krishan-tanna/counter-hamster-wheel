import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChangePage } from '../../src/contract.ts';
import { decodeCursor, encodeCursor, scopesDigest } from '../../src/slack/cursor.ts';
import { createSlackConnector } from '../../src/slack/index.ts';
import { tsOf, type FakeSlack } from './fake-slack.ts';
import {
  DAY,
  HOUR,
  MINUTE,
  advance,
  channelScope,
  credentials,
  ctxOf,
  tsAgo,
  useFakeClock,
  world,
} from './helpers.ts';

const connector = createSlackConnector();
const GENERAL = channelScope('C0GENERAL1');

const list = (fake: FakeSlack, scopes = [GENERAL], cursor: string | null = null, pageSize = 1000) =>
  connector.listChanges({ credentials: credentials(), scopes, cursor, pageSize }, ctxOf(fake));
const failure = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: unknown) => e as Error & { code: string },
  );
/** Calls until hasMore is false; returns every change id and the last cursor. */
async function drain(
  fake: FakeSlack,
  scopes = [GENERAL],
  cursor: string | null = null,
  pageSize = 1000,
) {
  const ids: string[] = [];
  let page: ChangePage;
  let calls = 0;
  do {
    page = await list(fake, scopes, cursor, pageSize);
    ids.push(...page.changes.map((c) => c.externalId));
    cursor = page.nextCursor ?? cursor;
    calls += 1;
  } while (page.hasMore && calls < 100);
  return { ids, cursor, calls };
}

/** listChanges (W3, W4; BR3.1 to BR3.7, BR2.2, NFR1.4, NFR4.14). */
describe('listChanges', () => {
  beforeEach(() => useFakeClock());
  afterEach(() => vi.useRealTimers());

  it('a null cursor reads the last 30 days with limit=999 and upserts each thread once, then turns incremental', async () => {
    const fake = world();
    const t3 = fake.channels.get('C0GENERAL1')!.messages[0]!.ts;
    fake.post('C0GENERAL1', { ts: tsAgo(31 * DAY), user: 'U0ALICE01', text: 'too old' });
    const page = await list(fake);
    const [history] = fake.calls('conversations.history');
    expect(history!.form).toMatchObject({
      channel: 'C0GENERAL1',
      limit: '999',
      oldest: tsOf(Date.now() - 30 * DAY, 0),
    });
    expect(page.hasMore).toBe(false);
    // Newest first: the broadcast reply names its thread first, then the file message.
    expect(page.changes).toEqual([
      { type: 'upsert', externalId: `thread:C0GENERAL1:${t3}`, scopeId: 'channel:C0GENERAL1' },
      {
        type: 'upsert',
        externalId: `thread:C0GENERAL1:${fake.channels.get('C0GENERAL1')!.messages[3]!.ts}`,
        scopeId: 'channel:C0GENERAL1',
      },
    ]);
    expect(decodeCursor(page.nextCursor)).toEqual({
      v: 1,
      scopesDigest: scopesDigest(['channel:C0GENERAL1']),
      phase: 'incremental',
      since: new Date().toISOString(),
      passStartedAt: new Date().toISOString(),
    });
  });

  it('a stale cursor (other scopes, unreadable, or a last pass over 30 days ago) starts a full listing', async () => {
    const fake = world();
    const { cursor } = await drain(fake);
    const old = encodeCursor({
      ...decodeCursor(cursor)!,
      since: new Date(Date.now() - 31 * DAY).toISOString(),
    });
    for (const stale of [
      old,
      'garbage',
      encodeCursor({ ...decodeCursor(cursor)!, scopesDigest: 'other' }),
    ]) {
      fake.requests = [];
      await list(fake, [GENERAL], stale);
      expect(fake.calls('conversations.history')[0]!.form.oldest).toBe(
        tsOf(Date.now() - 30 * DAY, 0),
      );
    }
  });

  it('an incremental check reads at least 7 days, reporting only what changed since the last pass minus 10 minutes', async () => {
    const fake = world();
    const { cursor } = await drain(fake);
    advance(2 * MINUTE);
    const fresh = tsAgo(30_000);
    fake.post('C0GENERAL1', { ts: fresh, user: 'U0ALICE01', text: 'new' });
    fake.requests = [];
    const page = await list(fake, [GENERAL], cursor);
    expect(fake.calls('conversations.history')[0]!.form.oldest).toBe(tsOf(Date.now() - 7 * DAY, 0));
    expect(page.changes.map((c) => c.externalId)).toEqual([`thread:C0GENERAL1:${fresh}`]);
  });

  it('after an outage the window reaches back to the last pass (at most 30 days)', async () => {
    const fake = world();
    const { cursor } = await drain(fake);
    advance(12 * DAY);
    fake.requests = [];
    await list(fake, [GENERAL], cursor);
    expect(fake.calls('conversations.history')[0]!.form.oldest).toBe(
      tsOf(Date.now() - 12 * DAY - 10 * MINUTE, 0),
    );
  });

  it('counts a message by its edit time or latest reply time, and a deleted first message with replies by its latest reply', async () => {
    const fake = world();
    const old = tsAgo(2 * DAY);
    const gone = tsAgo(2 * DAY, 200);
    fake.post('C0GENERAL1', { ts: old, user: 'U0ALICE01', text: 'old' });
    fake.post('C0GENERAL1', { ts: gone, subtype: 'tombstone', text: 'This message was deleted.' });
    const { cursor } = await drain(fake);
    advance(5 * MINUTE);
    fake.channels.get('C0GENERAL1')!.messages.find((m) => m.ts === old)!.editedTs = tsAgo(MINUTE);
    fake.post('C0GENERAL1', {
      ts: tsAgo(MINUTE, 300),
      user: 'U0BOB0001',
      text: 'late reply',
      threadTs: gone,
    });
    const page = await list(fake, [GENERAL], cursor);
    expect(page.changes.map((c) => c.externalId).sort()).toEqual(
      [`thread:C0GENERAL1:${old}`, `thread:C0GENERAL1:${gone}`].sort(),
    );
  });

  it('ignores system subtypes and counts ordinary, bot, broadcast, file and me messages; a reply maps to its thread', async () => {
    const fake = world();
    fake.channels.get('C0GENERAL1')!.messages = [];
    const t = (n: number) => tsAgo(HOUR, n);
    for (const [n, subtype] of [
      [1, 'channel_join'],
      [2, 'channel_topic'],
      [3, 'group_purpose'],
      [4, 'pinned_item'],
      [5, 'bot_add'],
    ] as const)
      fake.post('C0GENERAL1', { ts: t(n), subtype, text: 'notice' });
    for (const [n, subtype] of [
      [11, undefined],
      [12, 'bot_message'],
      [13, 'file_share'],
      [14, 'me_message'],
    ] as const)
      fake.post('C0GENERAL1', {
        ts: t(n),
        user: 'U0ALICE01',
        ...(subtype ? { subtype } : {}),
        text: 'counts',
      });
    fake.post('C0GENERAL1', {
      ts: t(15),
      user: 'U0ALICE01',
      subtype: 'thread_broadcast',
      text: 'b',
      threadTs: t(11),
    });
    const ids = (await list(fake)).changes.map((c) => c.externalId).sort();
    expect(ids).toEqual([11, 12, 13, 14].map((n) => `thread:C0GENERAL1:${t(n)}`).sort());
  });

  it('never reads channels that were not chosen', async () => {
    const fake = world();
    await drain(fake, [GENERAL, channelScope('G0PRIVATE1')]);
    expect(new Set(fake.calls('conversations.history').map((r) => r.form.channel))).toEqual(
      new Set(['C0GENERAL1', 'G0PRIVATE1']),
    );
  });

  it('refuses more than 50 chosen channels', async () => {
    const fake = world();
    const many = Array.from({ length: 51 }, (_, i) =>
      channelScope(`C0MANY${String(i).padStart(3, '0')}`),
    );
    expect(await failure(list(fake, many))).toMatchObject({
      code: 'not-supported',
      message: 'choose at most 50 Slack channels',
    });
    expect(fake.requests).toEqual([]);
  });

  it('stops at pageSize with its position and resumes there, never returning more than pageSize', async () => {
    const fake = world();
    fake.channels.get('C0GENERAL1')!.messages = [];
    for (let i = 0; i < 25; i += 1)
      fake.post('C0GENERAL1', { ts: tsAgo(HOUR, i), user: 'U0ALICE01', text: `m${i}` });
    const first = await list(fake, [GENERAL, channelScope('G0PRIVATE1')], null, 10);
    expect(first.changes).toHaveLength(10);
    expect(first.hasMore).toBe(true);
    expect(Number(fake.calls('conversations.history')[0]!.form.limit)).toBeLessThanOrEqual(10);
    expect(decodeCursor(first.nextCursor)!.position).toMatchObject({
      index: 0,
      pageCursor: expect.any(String),
    });
    const { ids, calls } = await drain(
      fake,
      [GENERAL, channelScope('G0PRIVATE1')],
      first.nextCursor,
      10,
    );
    expect(new Set([...first.changes.map((c) => c.externalId), ...ids]).size).toBe(26);
    expect(calls).toBeGreaterThanOrEqual(2);
  });

  it('an incremental check reads 999 and reads a page again with a smaller limit only when it holds too many changes', async () => {
    const fake = world();
    const { cursor } = await drain(fake);
    advance(2 * MINUTE);
    fake.requests = [];
    await list(fake, [GENERAL], cursor, 10);
    expect(fake.calls('conversations.history').map((r) => r.form.limit)).toEqual(['999']);
    for (let i = 0; i < 15; i += 1)
      fake.post('C0GENERAL1', { ts: tsAgo(10_000, i), user: 'U0ALICE01', text: `m${i}` });
    fake.requests = [];
    const page = await list(fake, [GENERAL], cursor, 10);
    expect(page.changes).toHaveLength(10);
    expect(fake.calls('conversations.history').map((r) => r.form.limit)).toEqual(['999', '10']);
  });

  it('stops after 45 seconds with hasMore and resumes at the next channel', async () => {
    const fake = world();
    fake.tickMs = 50_000;
    const scopes = [GENERAL, channelScope('G0PRIVATE1')];
    const first = await list(fake, scopes);
    expect(first.hasMore).toBe(true);
    expect(fake.calls('conversations.history')).toHaveLength(1);
    expect(decodeCursor(first.nextCursor)!.position).toEqual({ index: 1 });
    fake.requests = [];
    await list(fake, scopes, first.nextCursor);
    expect(fake.calls('conversations.history')[0]!.form.channel).toBe('G0PRIVATE1');
  });

  it('joins a public channel it is not in once, then reads it', async () => {
    const fake = world();
    const page = await list(fake, [channelScope('C0RANDOM01')]);
    expect(fake.methods()).toEqual([
      'conversations.history',
      'conversations.join',
      'conversations.history',
    ]);
    expect(page.changes).toHaveLength(1);
  });

  it('a failed join is not-supported naming the channel and the error', async () => {
    const fake = world();
    fake.fail('conversations.join', { error: 'restricted_action' });
    expect(await failure(list(fake, [channelScope('C0RANDOM01')]))).toMatchObject({
      code: 'not-supported',
      message: 'the app could not join the Slack channel C0RANDOM01: restricted_action',
    });
  });

  it("gives BR3.5's messages for a private channel the app is not in, a vanished and an archived channel", async () => {
    const fake = world();
    expect(await failure(list(fake, [channelScope('C0SECRET01')]))).toMatchObject({
      code: 'not-supported',
      message: 'invite the app to the private channel C0SECRET01',
    });
    expect(await failure(list(fake, [channelScope('C0GONE0001')]))).toMatchObject({
      code: 'not-supported',
      message: 'the Slack channel C0GONE0001 no longer exists or was archived',
    });
    expect(await failure(list(fake, [channelScope('C0ARCHIVE1')]))).toMatchObject({
      code: 'not-supported',
      message: 'the Slack channel C0ARCHIVE1 no longer exists or was archived',
    });
    fake.fail('conversations.history', { error: 'is_archived' });
    expect(await failure(list(fake, [GENERAL]))).toMatchObject({
      message: 'the Slack channel C0GENERAL1 no longer exists or was archived',
    });
  });

  it('a rate-limited call returns no page, so the stored position is kept', async () => {
    const fake = world();
    fake.fail('conversations.history', { status: 429, retryAfter: '20' });
    expect(await failure(list(fake))).toMatchObject({
      code: 'rate-limited',
      retryAfterSeconds: 20,
    });
  });

  it('with the 2-minute checks faked, a new message, a new reply and an edit are each reported on the next check', async () => {
    const fake = world();
    let { cursor } = await drain(fake);
    const t3 = fake.channels.get('C0GENERAL1')!.messages[0]!.ts;
    const step = async () => {
      advance(2 * MINUTE);
      const page = await list(fake, [GENERAL], cursor);
      cursor = page.nextCursor ?? cursor;
      return page.changes.map((c) => c.externalId);
    };
    const fresh = tsAgo(0, 900);
    fake.post('C0GENERAL1', { ts: fresh, user: 'U0ALICE01', text: 'new' });
    expect(await step()).toEqual([`thread:C0GENERAL1:${fresh}`]);
    fake.post('C0GENERAL1', { ts: tsAgo(0, 901), user: 'U0BOB0001', text: 'reply', threadTs: t3 });
    expect(await step()).toContain(`thread:C0GENERAL1:${t3}`);
    const plain = fake.channels.get('C0GENERAL1')!.messages[3]!;
    plain.editedTs = tsAgo(0, 902);
    expect(await step()).toContain(`thread:C0GENERAL1:${plain.ts}`);
  });
});
