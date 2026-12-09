import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Change, ScopeSelection } from '../../src/contract.ts';
import { decodeCursor } from '../../src/microsoft/cursor.ts';
import { createMicrosoftConnector } from '../../src/microsoft/index.ts';
import { clearTokenCache } from '../../src/microsoft/token.ts';
import type { FakeMicrosoft } from './fake-microsoft.ts';
import {
  HOUR,
  NOW,
  ago,
  channelScope,
  chatScope,
  credentials,
  ctxOf,
  folderScope,
  useFakeClock,
  world,
} from './helpers.ts';

const connector = createMicrosoftConnector();
const list = (
  fake: FakeMicrosoft,
  scopes: ScopeSelection[],
  cursor: string | null,
  pageSize = 100,
) => connector.listChanges({ credentials: credentials(), scopes, cursor, pageSize }, ctxOf(fake));
const failure = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: unknown) => e as Error,
  );

async function drain(
  fake: FakeMicrosoft,
  scopes: ScopeSelection[],
  cursor: string | null,
  pageSize = 100,
) {
  const all: Change[] = [];
  let pages = 0;
  for (;;) {
    const page = await list(fake, scopes, cursor, pageSize);
    all.push(...page.changes);
    cursor = page.nextCursor ?? cursor;
    pages += 1;
    if (!page.hasMore || pages > 50) return { all, cursor, pages };
  }
}

/** The chat pass (W5; BR3.4, BR3.6, AC1.2.2, NFR1.3). */
describe('channel and group chat pass', () => {
  beforeEach(() => {
    clearTokenCache();
    useFakeClock();
  });
  afterEach(() => vi.useRealTimers());

  it('reports one upsert per channel conversation changed since chatSince minus 10 minutes; a channel not chosen is never requested', async () => {
    const fake = world();
    fake.thread({
      teamId: 't-eng',
      channelId: 'c-design',
      root: { id: 'd-1', createdDateTime: ago(HOUR), text: 'design' },
      replies: [],
    });
    const scopes = [channelScope('t-eng', 'c-gen')];
    const first = await list(fake, scopes, null);
    expect(first.changes).toEqual([
      { type: 'upsert', externalId: 'thread:t-eng:c-gen:m-1', scopeId: 'channel:t-eng:c-gen' },
    ]);
    expect(fake.requests.some((r) => r.path.includes('c-design'))).toBe(false);
    expect(decodeCursor(first.nextCursor)!.chatSince).toBe(NOW.toISOString());

    // Nothing new: an old conversation is not reported again; a new reply reports its conversation.
    vi.setSystemTime(NOW.getTime() + 2 * HOUR);
    expect((await list(fake, scopes, first.nextCursor)).changes).toEqual([]);
    fake.threads[0]!.replies.push({
      id: 'm-1-r2',
      createdDateTime: new Date().toISOString(),
      text: 'later',
    });
    expect((await list(fake, scopes, first.nextCursor)).changes).toEqual([
      { type: 'upsert', externalId: 'thread:t-eng:c-gen:m-1', scopeId: 'channel:t-eng:c-gen' },
    ]);
  });

  it('a deleted root message is a delete', async () => {
    const fake = world();
    fake.threads[0]!.root.deletedDateTime = ago(HOUR / 2);
    const page = await list(fake, [channelScope('t-eng', 'c-gen')], null);
    expect(page.changes).toEqual([{ type: 'delete', externalId: 'thread:t-eng:c-gen:m-1' }]);
  });

  it('group chats: messages filtered and ordered by lastModifiedDateTime, one upsert per UTC day', async () => {
    const fake = world();
    const chat = fake.chats.get('chat-plan')!;
    chat.messages.push(
      { id: 'cm-2', createdDateTime: '2026-12-07T23:30:00.000Z', text: 'late' },
      { id: 'cm-3', createdDateTime: '2026-12-07T08:00:00.000Z', text: 'early' },
      { id: 'cm-old', createdDateTime: '2026-10-01T08:00:00.000Z', text: 'too old' },
    );
    const page = await list(fake, [chatScope('chat-plan')], null);
    expect(page.changes).toEqual([
      { type: 'upsert', externalId: 'chatday:chat-plan:2026-12-08', scopeId: 'chat:chat-plan' },
      { type: 'upsert', externalId: 'chatday:chat-plan:2026-12-07', scopeId: 'chat:chat-plan' },
    ]);
    const request = fake.graphRequests().find((r) => r.path === '/v1.0/chats/chat-plan/messages')!;
    const url = new URL(request.url);
    expect(url.searchParams.get('$filter')).toMatch(/^lastModifiedDateTime gt /);
    expect(url.searchParams.get('$orderby')).toBe('lastModifiedDateTime desc');
  });

  it('channel and chat ids that contain colons, as Teams ids do, are listed and fetched', async () => {
    const fake = world();
    const channelId = '19:generated-channel@thread.tacv2';
    const chatId = '19:generated-chat@thread.v2';
    fake.teams.get('t-eng')!.channels.push({ id: channelId, displayName: 'Colons' });
    fake.thread({
      teamId: 't-eng',
      channelId,
      root: {
        id: '1700000000000',
        createdDateTime: ago(HOUR),
        author: 'Bob Generated',
        subject: 'Ids',
        text: 'hi',
      },
      replies: [],
    });
    fake.chat({
      id: chatId,
      chatType: 'group',
      topic: 'Colon chat',
      members: ['Alice Generated', 'Bob Generated', 'Dave Generated'],
      memberIds: ['u-alice'],
      messages: [
        {
          id: 'cc-1',
          createdDateTime: '2026-12-08T07:00:00.000Z',
          author: 'Bob Generated',
          text: 'yo',
        },
      ],
    });
    const page = await list(fake, [channelScope('t-eng', channelId), chatScope(chatId)], null);
    const ids = page.changes.map((c) => c.externalId);
    expect(ids).toEqual([
      `thread:t-eng:${channelId}:1700000000000`,
      `chatday:${chatId}:2026-12-08`,
    ]);
    for (const externalId of ids) {
      const doc = await connector.fetchDocument(
        { credentials: credentials(), externalId },
        ctxOf(fake),
      );
      expect(doc.externalId).toBe(externalId);
    }
  });

  it('a chosen chat that is not a group chat is refused and its messages never read', async () => {
    const fake = world();
    expect(await failure(list(fake, [chatScope('chat-11')], null))).toMatchObject({
      code: 'not-supported',
      message: 'a chosen scope is no longer reachable: chat:chat-11',
    });
    expect(fake.requests.some((r) => r.path.includes('chat-11/messages'))).toBe(false);
  });

  it('more than 200 channel-kind scopes is not-supported', async () => {
    const fake = world();
    const scopes = Array.from({ length: 201 }, (_, n) => chatScope(`chat-${n}`));
    expect(await failure(list(fake, scopes, null))).toMatchObject({
      code: 'not-supported',
      message: 'more than 200 channels and chats are chosen; choose fewer',
    });
  });

  it('a Teams scope refused with every permission present fails the whole call, naming the scope; folder-only connections make no Teams request', async () => {
    const fake = world();
    fake.refused.push('/channels/c-gen/messages');
    expect(
      await failure(
        list(fake, [folderScope('d-docs', 'f-hr'), channelScope('t-eng', 'c-gen')], null),
      ),
    ).toMatchObject({
      code: 'not-supported',
      message: 'a chosen scope is no longer reachable: channel:t-eng:c-gen',
    });
    const files = world();
    await list(files, [folderScope('d-docs', 'f-hr')], null);
    expect(files.graphRequests().some((r) => /teams|chats|onlineMeetings/.test(r.path))).toBe(
      false,
    );
  });

  it('a long pass pages through chatPosition with no conversation dropped; 200 busy conversations are all reached within four pages (NFR1.3)', async () => {
    const fake = world();
    const scopes: ScopeSelection[] = [];
    const channels = Array.from({ length: 200 }, (_, n) => ({
      id: `c-${n}`,
      displayName: `C${n}`,
    }));
    fake.team({ id: 't-busy', displayName: 'Busy', channels });
    for (const c of channels) {
      scopes.push(channelScope('t-busy', c.id));
      fake.thread({
        teamId: 't-busy',
        channelId: c.id,
        root: { id: `r-${c.id}`, createdDateTime: ago(HOUR), text: 'busy' },
        replies: [],
      });
    }
    fake.tickMs = 500;
    const result = await drain(fake, scopes, null, 100);
    const reported = new Set(result.all.map((c) => c.externalId));
    expect(reported.size).toBe(200);
    // R-05: with 0.5 s per request and pageSize 100, the last conversation is reached on page 3.
    expect(result.pages).toBe(3);
    expect(decodeCursor(result.cursor)!.chatPosition).toBeUndefined();
  });

  /** R-01, R-03 (review-01): a busy channel is paged inside itself, never over pageSize. */
  function busyChannel(fake: FakeMicrosoft, threads: number) {
    fake.team({ id: 't-big', displayName: 'Big', channels: [{ id: 'c-big', displayName: 'Big' }] });
    for (let n = 0; n < threads; n += 1)
      fake.thread({
        teamId: 't-big',
        channelId: 'c-big',
        root: { id: `big-${n}`, createdDateTime: ago((n + 1) * 60_000), text: 'busy' },
        replies: [],
      });
    return [channelScope('t-big', 'c-big')];
  }

  it('a channel with more threads than pageSize returns at most pageSize per call, every thread exactly once', async () => {
    const fake = world();
    const scopes = busyChannel(fake, 75);
    const pages: Change[][] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 10; i += 1) {
      const page = await list(fake, scopes, cursor, 30);
      pages.push(page.changes);
      expect(page.changes.length).toBeLessThanOrEqual(30);
      cursor = page.nextCursor ?? cursor;
      if (!page.hasMore) break;
    }
    expect(pages.map((p) => p.length)).toEqual([30, 30, 15]);
    const ids = pages.flat().map((c) => c.externalId);
    expect(new Set(ids).size).toBe(75);
    expect(ids).toHaveLength(75);
    expect(cursor!.length).toBeLessThanOrEqual(4_000);
  });

  it('a resumed channel continues where it stopped, not from its newest message', async () => {
    const fake = world();
    const scopes = busyChannel(fake, 75);
    const first = await list(fake, scopes, null, 30);
    expect(first.hasMore).toBe(true);
    expect(first.changes.at(-1)!.externalId).toBe('thread:t-big:c-big:big-29');
    fake.requests.length = 0;
    const second = await list(fake, scopes, first.nextCursor, 30);
    expect(second.changes[0]!.externalId).toBe('thread:t-big:c-big:big-30');
    const third = await list(fake, scopes, second.nextCursor, 30);
    expect(third.changes[0]!.externalId).toBe('thread:t-big:c-big:big-60');
    // The third call starts from Graph's second page, not from the newest messages.
    const reads = fake.graphRequests().filter((r) => r.path.endsWith('/channels/c-big/messages'));
    expect(new URL(reads.at(-1)!.url).searchParams.get('$skiptoken')).toBe('50');
  });
});
