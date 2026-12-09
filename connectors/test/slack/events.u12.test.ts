import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Connector } from '../../src/contract.ts';
import { createSlackConnector } from '../../src/slack/index.ts';
import { TEAM } from './fake-slack.ts';
import {
  SIGNING_SECRET,
  advance,
  channelScope,
  credentials,
  ctxOf,
  signEvent,
  useFakeClock,
  world,
} from './helpers.ts';

const connector = createSlackConnector() as Required<Connector>;
const enc = (s: string) => new TextEncoder().encode(s);
const TS = '1765270800.000100';
const REPLY = '1765270900.000200';

async function verify(
  body: string,
  headers = signEvent(body, SIGNING_SECRET),
  secret = SIGNING_SECRET,
) {
  return connector.verifyPush({ headers, query: {}, body: enc(body), secret });
}
const without = (headers: Record<string, string>, name: string) =>
  Object.fromEntries(Object.entries(headers).filter(([k]) => k !== name));
const callback = (event: Record<string, unknown>) =>
  JSON.stringify({ type: 'event_callback', team_id: TEAM, event_id: 'Ev01', event });
const message = (o: Record<string, unknown> = {}) =>
  callback({ type: 'message', channel: 'C0GENERAL1', user: 'U0ALICE01', text: 'hi', ts: TS, ...o });
const upsert = (ts: string, channel = 'C0GENERAL1') => ({
  type: 'upsert',
  externalId: `thread:${channel}:${ts}`,
  scopeId: `channel:${channel}`,
});

/** verifyPush (NFR5.30, NFR5.31, BR5.2 to BR5.4). */
describe('verifyPush: signature', () => {
  beforeEach(() => useFakeClock());
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('accepts a correct signature', async () => {
    expect(await verify(message())).toEqual({ valid: true, changes: [upsert(TS)] });
  });

  it('refuses a wrong signature, a wrong or empty secret and a body changed by one byte', async () => {
    const body = message();
    const signed = signEvent(body, SIGNING_SECRET);
    expect(await verify(body, { ...signed, 'x-slack-signature': `v0=${'0'.repeat(64)}` })).toEqual({
      valid: false,
    });
    expect(await verify(body, signEvent(body, 'f'.repeat(32)))).toEqual({ valid: false });
    expect(await verify(body, signed, '')).toEqual({ valid: false });
    expect(await verify(body.replace('"hi"', '"hj"'), signed)).toEqual({ valid: false });
  });

  it('refuses a timestamp 301 seconds old or ahead, missing, non-numeric or 13 digits', async () => {
    const body = message();
    const now = Math.floor(Date.now() / 1000);
    expect((await verify(body, signEvent(body, SIGNING_SECRET, now - 300))).valid).toBe(true);
    for (const ts of [now - 301, now + 301, 1765270800123])
      expect(await verify(body, signEvent(body, SIGNING_SECRET, ts))).toEqual({ valid: false });
    const signed = signEvent(body, SIGNING_SECRET);
    const noTs = without(signed, 'x-slack-request-timestamp');
    expect(await verify(body, noTs)).toEqual({ valid: false });
    expect(await verify(body, { ...signed, 'x-slack-request-timestamp': 'abc' })).toEqual({
      valid: false,
    });
  });

  it('an event that was valid stops being valid five minutes later', async () => {
    const body = message();
    const headers = signEvent(body, SIGNING_SECRET);
    advance(301_000);
    expect(await verify(body, headers)).toEqual({ valid: false });
  });

  it('refuses a signature of the wrong shape, in upper-case hex, or missing', async () => {
    const body = message();
    const signed = signEvent(body, SIGNING_SECRET);
    const sig = signed['x-slack-signature']!;
    for (const bad of [
      sig.replace('v0=', 'v1='),
      sig.slice(0, -2),
      `v0=${sig.slice(3).toUpperCase()}`,
    ])
      expect(await verify(body, { ...signed, 'x-slack-signature': bad })).toEqual({ valid: false });
    const noSig = without(signed, 'x-slack-signature');
    expect(await verify(body, noSig)).toEqual({ valid: false });
  });

  it('does not parse the body before the signature passes', async () => {
    const parse = vi.spyOn(JSON, 'parse');
    const body = message();
    await verify(body, {
      ...signEvent(body, SIGNING_SECRET),
      'x-slack-signature': `v0=${'1'.repeat(64)}`,
    });
    expect(parse).not.toHaveBeenCalled();
    expect(await verify('not json')).toEqual({ valid: false });
  });
});

describe('verifyPush: url_verification', () => {
  beforeEach(() => useFakeClock());
  afterEach(() => vi.useRealTimers());
  const check = (challenge: unknown) =>
    JSON.stringify({ type: 'url_verification', token: 'legacy', challenge });

  it('echoes a signed 1 to 200 printable-character challenge as text/plain with no changes', async () => {
    for (const challenge of [
      'a',
      'x'.repeat(200),
      '3eZbrw1aBm2rZgRNFdxV2595E9CY3gmdALWMmHkvFXO7tYXAYM8P',
    ])
      expect(await verify(check(challenge))).toEqual({
        valid: true,
        challengeResponse: { status: 200, contentType: 'text/plain', body: challenge },
        changes: [],
      });
  });

  it('refuses an empty, longer, non-printable or unsigned challenge', async () => {
    for (const challenge of ['', 'x'.repeat(201), 'a\nb', 'é', 42])
      expect(await verify(check(challenge))).toEqual({ valid: false });
    const body = check('abc');
    expect(await verify(body, { 'content-type': 'application/json' })).toEqual({ valid: false });
  });
});

describe('verifyPush: message events (BR5.4)', () => {
  beforeEach(() => useFakeClock());
  afterEach(() => vi.useRealTimers());
  const changes = async (body: string) =>
    (await verify(body)) as { valid: boolean; changes?: unknown[] };

  it('a new message, a reply and a broadcast reply each upsert their thread', async () => {
    expect((await changes(message())).changes).toEqual([upsert(TS)]);
    expect((await changes(message({ ts: REPLY, thread_ts: TS }))).changes).toEqual([upsert(TS)]);
    expect(
      (await changes(message({ ts: REPLY, thread_ts: TS, subtype: 'thread_broadcast' }))).changes,
    ).toEqual([upsert(TS)]);
    expect(
      (await changes(message({ subtype: 'bot_message', bot_id: 'B1', user: undefined }))).changes,
    ).toEqual([upsert(TS)]);
  });

  it('message_changed upserts the thread of the changed message, a tombstone included', async () => {
    const changed = (m: Record<string, unknown>) =>
      message({
        subtype: 'message_changed',
        ts: '1765271000.000300',
        hidden: true,
        message: m,
        previous_message: { ts: m.ts },
      });
    expect(
      (await changes(changed({ type: 'message', ts: REPLY, thread_ts: TS, text: 'edited' })))
        .changes,
    ).toEqual([upsert(TS)]);
    expect(
      (
        await changes(
          changed({
            type: 'message',
            ts: TS,
            subtype: 'tombstone',
            text: 'This message was deleted.',
          }),
        )
      ).changes,
    ).toEqual([upsert(TS)]);
  });

  it('message_deleted upserts the thread of a reply or of a first message with replies, else deletes', async () => {
    const deleted = (previous: Record<string, unknown>) =>
      message({
        subtype: 'message_deleted',
        ts: '1765271000.000300',
        hidden: true,
        deleted_ts: previous.ts,
        previous_message: previous,
      });
    expect((await changes(deleted({ ts: REPLY, thread_ts: TS }))).changes).toEqual([upsert(TS)]);
    expect((await changes(deleted({ ts: TS, thread_ts: TS, reply_count: 2 }))).changes).toEqual([
      upsert(TS),
    ]);
    expect((await changes(deleted({ ts: TS }))).changes).toEqual([
      { type: 'delete', externalId: `thread:C0GENERAL1:${TS}`, scopeId: 'channel:C0GENERAL1' },
    ]);
  });

  it('a system message, a direct message channel or a malformed ts give no change', async () => {
    for (const body of [
      message({ subtype: 'channel_join' }),
      message({ subtype: 'pinned_item' }),
      message({ channel: 'D0DIRECT01' }),
      message({ channel: 'C0BAD-ID' }),
      message({ ts: '1765270800' }),
      message({ ts: REPLY, thread_ts: 'x' }),
    ])
      expect(await changes(body)).toEqual({ valid: true, changes: [] });
  });

  it('answers other event types and envelopes valid with no changes; never more than 100 changes', async () => {
    expect(await changes(callback({ type: 'reaction_added', user: 'U1' }))).toEqual({
      valid: true,
      changes: [],
    });
    expect(
      await changes(JSON.stringify({ type: 'app_rate_limited', minute_rate_limited: 1 })),
    ).toEqual({ valid: true, changes: [] });
    expect((await changes(message())).changes!.length).toBeLessThanOrEqual(100);
  });
});

/** subscribe, renew, unsubscribe (BR5.1, BR5.5). */
describe('subscription', () => {
  it('subscribe checks the scopes, calls auth.test once and returns slack:<teamId>, no expiry and the signing secret', async () => {
    const fake = world();
    const sub = await connector.subscribe(
      {
        credentials: credentials(),
        scopes: [channelScope('C0GENERAL1')],
        callbackUrl: 'https://ce.example.org/v1/x',
      },
      ctxOf(fake),
    );
    expect(sub).toEqual({
      subscriptionId: `slack:${TEAM}`,
      expiresAt: null,
      secret: SIGNING_SECRET,
    });
    expect(fake.methods()).toEqual(['auth.test']);
    const many = Array.from({ length: 51 }, (_, i) =>
      channelScope(`C0MANY${String(i).padStart(3, '0')}`),
    );
    await expect(
      connector.subscribe(
        { credentials: credentials(), scopes: many, callbackUrl: 'https://ce.example.org/v1/x' },
        ctxOf(fake),
      ),
    ).rejects.toMatchObject({ code: 'not-supported' });
    fake.revoked = true;
    await expect(
      connector.subscribe(
        { credentials: credentials(), scopes: [], callbackUrl: 'https://ce.example.org/v1/x' },
        ctxOf(fake),
      ),
    ).rejects.toMatchObject({ code: 'auth-expired' });
  });

  it('renew returns no expiry and unsubscribe returns, both with no request', async () => {
    const fake = world();
    expect(
      await connector.renew(
        { credentials: credentials(), subscriptionId: `slack:${TEAM}` },
        ctxOf(fake),
      ),
    ).toEqual({
      expiresAt: null,
    });
    await expect(
      connector.unsubscribe(
        { credentials: credentials(), subscriptionId: `slack:${TEAM}` },
        ctxOf(fake),
      ),
    ).resolves.toBeUndefined();
    expect(fake.requests).toEqual([]);
  });
});
