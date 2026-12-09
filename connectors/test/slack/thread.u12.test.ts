import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkDocument } from '../../src/check.ts';
import { MAX_TEXT_CHARS } from '../../src/contract.ts';
import { createSlackConnector } from '../../src/slack/index.ts';
import type { FakeSlack } from './fake-slack.ts';
import { HOUR, MINUTE, credentials, ctxOf, tsAgo, useFakeClock, world } from './helpers.ts';

const connector = createSlackConnector();
const fetchDoc = (fake: FakeSlack, externalId: string) =>
  connector.fetchDocument({ credentials: credentials(), externalId }, ctxOf(fake));
const failure = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: unknown) => e as Error & { code: string },
  );
const iso = (ts: string) => new Date(Number(ts) * 1000).toISOString();

/** fetchDocument (W5; BR4.1 to BR4.4, BR3.6, NFR6.10, NFR10.11). */
describe('fetchDocument', () => {
  beforeEach(() => useFakeClock());
  afterEach(() => vi.useRealTimers());

  it('builds the thread oldest first as <author> (<time>): blocks, with title, permalink, author and latest time', async () => {
    const fake = world();
    const [root, r1, r2, , , broadcast] = fake.channels.get('C0GENERAL1')!.messages;
    const doc = await fetchDoc(fake, `thread:C0GENERAL1:${root!.ts}`);
    expect(doc).toEqual({
      externalId: `thread:C0GENERAL1:${root!.ts}`,
      kind: 'message',
      title: '#C0GENERAL1: Launch plan for Friday',
      url: `https://generated-test.slack.com/archives/C0GENERAL1/p${root!.ts.replace('.', '')}`,
      author: 'alice.g',
      sourceTimestamp: iso(broadcast!.ts),
      text: [
        `alice.g (${iso(root!.ts)}):\nLaunch plan for Friday`,
        `Bob Generated (${iso(r1!.ts)}):\nAgreed`,
        `Deploy Bot (${iso(r2!.ts)}):\nDeploy queued`,
        `alice.g (${iso(broadcast!.ts)}):\nAlso in the channel`,
      ].join('\n\n'),
    });
    expect(checkDocument(doc).ok).toBe(true);
  });

  it('turns markup into text, names files without reading them, and looks each person up once', async () => {
    const fake = world();
    const msg = fake.channels.get('C0GENERAL1')!.messages[3]!;
    const doc = await fetchDoc(fake, `thread:C0GENERAL1:${msg.ts}`);
    expect(doc.text).toBe(
      `Bob Generated (${iso(msg.ts)}):\nHi @alice.g, see #random and the doc (https://example.org/doc)\n[file: notes.pdf]`,
    );
    const looked = fake.calls('users.info').map((r) => r.form.user);
    expect(looked.sort()).toEqual(['U0ALICE01', 'U0BOB0001']);
    for (const r of fake.requests) expect(r.url).toMatch(/^https:\/\/slack\.com\/api\//);
  });

  it('reads every page of replies; the edit time counts as the latest time', async () => {
    const fake = world();
    fake.pageLimit = 2;
    const root = tsAgo(HOUR, 777);
    fake.post('C0GENERAL1', { ts: root, user: 'U0ALICE01', text: 'root', editedTs: tsAgo(MINUTE) });
    for (let i = 1; i <= 4; i += 1)
      fake.post('C0GENERAL1', {
        ts: tsAgo(HOUR - i * 1000),
        user: 'U0BOB0001',
        text: `r${i}`,
        threadTs: root,
      });
    const doc = await fetchDoc(fake, `thread:C0GENERAL1:${root}`);
    expect(fake.calls('conversations.replies')).toHaveLength(3);
    expect(doc.text!.split('\n\n')).toHaveLength(5);
    expect(doc.sourceTimestamp).toBe(iso(tsAgo(MINUTE)));
  });

  it('leaves out system messages and the deleted placeholder; the author falls back to real name, then app name', async () => {
    const fake = world();
    const root = tsAgo(HOUR, 777);
    fake.user({ id: 'U0REAL0001', name: 'r', realName: 'Real Name Only' });
    fake.post('C0GENERAL1', { ts: root, subtype: 'tombstone', text: 'This message was deleted.' });
    fake.post('C0GENERAL1', {
      ts: tsAgo(HOUR - 1000),
      user: 'U0REAL0001',
      text: 'kept',
      threadTs: root,
    });
    fake.post('C0GENERAL1', {
      ts: tsAgo(HOUR - 2000),
      subtype: 'channel_join',
      user: 'U0REAL0001',
      text: 'joined',
      threadTs: root,
    });
    const doc = await fetchDoc(fake, `thread:C0GENERAL1:${root}`);
    expect(doc.text).toBe(`Real Name Only (${iso(tsAgo(HOUR - 1000))}):\nkept`);
    expect(doc.title).toBe('#C0GENERAL1: kept');
  });

  it('cuts the title text at 80 characters', async () => {
    const fake = world();
    const root = tsAgo(HOUR, 777);
    fake.post('C0GENERAL1', { ts: root, user: 'U0ALICE01', text: 'x'.repeat(200) });
    expect((await fetchDoc(fake, `thread:C0GENERAL1:${root}`)).title).toBe(
      `#C0GENERAL1: ${'x'.repeat(80)}`,
    );
  });

  it('cuts a thread over 5,000,000 characters at a message boundary', async () => {
    const fake = world();
    // One message a page keeps each answer under the 4 MB read limit.
    fake.pageLimit = 1;
    const root = tsAgo(HOUR, 777);
    fake.post('C0GENERAL1', { ts: root, user: 'U0ALICE01', text: 'a'.repeat(3_000_000) });
    fake.post('C0GENERAL1', {
      ts: tsAgo(HOUR - 1000),
      user: 'U0ALICE01',
      text: 'b'.repeat(2_000_001),
      threadTs: root,
    });
    const doc = await fetchDoc(fake, `thread:C0GENERAL1:${root}`);
    // Plain booleans: a failing diff of megabytes of text would not fit in memory.
    expect(doc.text!.length <= MAX_TEXT_CHARS).toBe(true);
    expect(doc.text!.endsWith('a')).toBe(true);
    expect(doc.text!.includes('bbb')).toBe(false);
  });

  it("a gone thread, a gone channel or nothing left is not-supported 'the conversation no longer exists'", async () => {
    const fake = world();
    const gone = { code: 'not-supported', message: 'the conversation no longer exists' };
    expect(await failure(fetchDoc(fake, 'thread:C0GENERAL1:1700000000.000100'))).toMatchObject(
      gone,
    );
    expect(await failure(fetchDoc(fake, 'thread:C0GONE0001:1700000000.000100'))).toMatchObject(
      gone,
    );
    const root = tsAgo(HOUR, 777);
    fake.post('C0GENERAL1', {
      ts: root,
      subtype: 'channel_join',
      user: 'U0BOB0001',
      text: 'joined',
    });
    expect(await failure(fetchDoc(fake, `thread:C0GENERAL1:${root}`))).toMatchObject(gone);
  });

  it('refuses a direct-message or malformed id with no request', async () => {
    const fake = world();
    for (const id of ['thread:D0DIRECT01:1700000000.000100', 'thread:C0GENERAL1:x', 'file:1'])
      expect(await failure(fetchDoc(fake, id))).toMatchObject({ code: 'not-supported' });
    expect(fake.requests).toEqual([]);
  });

  it('joins a public channel once to read a thread in it', async () => {
    const fake = world();
    const ts = fake.channels.get('C0RANDOM01')!.messages[0]!.ts;
    const doc = await fetchDoc(fake, `thread:C0RANDOM01:${ts}`);
    expect(doc.text).toContain('Random chat');
    expect(fake.calls('conversations.join')).toHaveLength(1);
  });

  it('a failure of one thread is thrown alone, as a C4 code', async () => {
    const fake = world();
    const ts = fake.channels.get('C0GENERAL1')!.messages[0]!.ts;
    fake.fail('chat.getPermalink', { status: 429, retryAfter: '5', times: 1 });
    expect(await failure(fetchDoc(fake, `thread:C0GENERAL1:${ts}`))).toMatchObject({
      code: 'rate-limited',
    });
    await expect(fetchDoc(fake, `thread:C0GENERAL1:${ts}`)).resolves.toMatchObject({
      kind: 'message',
    });
  });
});
