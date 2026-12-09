/**
 * Shared test helpers for U12: a bot token and signing secret generated at test start (nothing
 * secret is committed), a call context over the fake Slack, a fake clock, scope builders, an
 * event signer, and a made-up workspace (`T0TESTWS1`) most tests start from.
 */
import { createHmac, randomBytes } from 'node:crypto';
import { vi } from 'vitest';
import type { CallContext, ScopeSelection } from '../../src/contract.ts';
import { FakeSlack, tsOf } from './fake-slack.ts';

export const SECRET_MARKER = 'U12-SECRET-MARKER';
export const CONTENT_MARKER = 'U12-MARKER-DO-NOT-LEAK';
export const NOW = new Date('2026-12-09T10:00:00.000Z');
/** Generated per test run: the marker plus random bytes. */
export const BOT_TOKEN = `xoxb-${SECRET_MARKER}-${randomBytes(12).toString('hex')}`;
/** 32 hexadecimal characters, as Slack issues; it cannot carry the marker, so tests look for it. */
export const SIGNING_SECRET = randomBytes(16).toString('hex');

export const credentials = (o: { botToken?: string; signingSecret?: string } = {}) => ({
  botToken: o.botToken ?? BOT_TOKEN,
  signingSecret: o.signingSecret ?? SIGNING_SECRET,
});

export const ctxOf = (fake: FakeSlack, signal = new AbortController().signal): CallContext => ({
  fetch: fake.fetch,
  signal,
});

/** Only `Date` is faked, so promises and streams run as usual. */
export function useFakeClock(now = NOW) {
  vi.useFakeTimers({ toFake: ['Date'], now });
}
export const advance = (ms: number) => vi.setSystemTime(Date.now() + ms);
export const MINUTE = 60_000;
export const HOUR = 3_600_000;
export const DAY = 86_400_000;
/** A Slack ts `ms` before now; `micro` tells apart messages in the same second. */
export const tsAgo = (ms: number, micro = 100) => tsOf(Date.now() - ms, micro);

export const channelScope = (channelId: string): ScopeSelection => ({
  scopeId: `channel:${channelId}`,
  kind: 'channel',
  label: `#${channelId}`,
});

/** Slack's request signature headers for a body (BR5.2), as U8 passes them: lower case. */
export function signEvent(
  body: string | Uint8Array,
  secret: string,
  ts = Math.floor(Date.now() / 1000),
): Record<string, string> {
  const signature = createHmac('sha256', secret)
    .update(`v0:${ts}:`)
    .update(typeof body === 'string' ? Buffer.from(body) : body)
    .digest('hex');
  return {
    'x-slack-request-timestamp': String(ts),
    'x-slack-signature': `v0=${signature}`,
    'content-type': 'application/json',
  };
}

/**
 * The made-up workspace most tests start from (call after `useFakeClock`):
 * - people: alice (display name), bob (real name only); a bot app "Deploy Bot".
 * - channels: `C0GENERAL1` #general (public, member), `C0RANDOM01` #random (public, not a member),
 *   `G0PRIVATE1` #hr-private (private, member), `C0SHARED01` #partners (shared, member),
 *   `C0ARCHIVE1` #old-stuff (archived, not a member), `C0SECRET01` #secret-plans (private, not
 *   a member), `D0DIRECT01` (a direct message, never offered or read).
 * - in #general: a thread by alice 3 hours ago with replies from bob and the bot; a message by bob
 *   2 hours ago with mentions, a link and a file; a channel_join notice; a reply also sent to the
 *   channel.
 */
export function world(o: { marker?: string; token?: string } = {}) {
  const mark = o.marker ? ` ${o.marker}` : '';
  const fake = new FakeSlack();
  fake.token = o.token ?? BOT_TOKEN;
  const t3 = tsAgo(3 * HOUR);
  fake
    .user({
      id: 'U0ALICE01',
      name: 'alice',
      displayName: `alice.g${mark}`,
      realName: 'Alice Generated',
    })
    .user({ id: 'U0BOB0001', name: 'bob', realName: `Bob Generated${mark}` })
    .channel({ id: 'C0GENERAL1', name: `general${o.marker ? `-${o.marker}` : ''}`, messages: [] })
    .channel({ id: 'C0RANDOM01', name: 'random', member: false, messages: [] })
    .channel({ id: 'G0PRIVATE1', name: 'hr-private', isPrivate: true, messages: [] })
    .channel({ id: 'C0SHARED01', name: 'partners', isShared: true, messages: [] })
    .channel({ id: 'C0ARCHIVE1', name: 'old-stuff', isArchived: true, member: false, messages: [] })
    .channel({
      id: 'C0SECRET01',
      name: 'secret-plans',
      isPrivate: true,
      member: false,
      messages: [],
    })
    .channel({ id: 'D0DIRECT01', name: 'direct', isPrivate: true, messages: [] })
    .post('C0GENERAL1', { ts: t3, user: 'U0ALICE01', text: `Launch plan for Friday${mark}` })
    .post('C0GENERAL1', {
      ts: tsAgo(150 * MINUTE),
      user: 'U0BOB0001',
      text: `Agreed${mark}`,
      threadTs: t3,
    })
    .post('C0GENERAL1', {
      ts: tsAgo(140 * MINUTE),
      botName: `Deploy Bot${mark}`,
      subtype: 'bot_message',
      text: 'Deploy queued',
      threadTs: t3,
    })
    .post('C0GENERAL1', {
      ts: tsAgo(2 * HOUR),
      user: 'U0BOB0001',
      text: `Hi <@U0ALICE01>, see <#C0RANDOM01|random> and <https://example.org/doc|the doc>${mark}`,
      files: [`notes${mark}.pdf`],
      subtype: 'file_share',
    })
    .post('C0GENERAL1', {
      ts: tsAgo(90 * MINUTE),
      user: 'U0BOB0001',
      subtype: 'channel_join',
      text: '<@U0BOB0001> has joined the channel',
    })
    .post('C0GENERAL1', {
      ts: tsAgo(HOUR),
      user: 'U0ALICE01',
      subtype: 'thread_broadcast',
      text: `Also in the channel${mark}`,
      threadTs: t3,
    })
    .post('G0PRIVATE1', { ts: tsAgo(4 * HOUR), user: 'U0ALICE01', text: `Private note${mark}` })
    .post('C0SHARED01', { ts: tsAgo(5 * HOUR), user: 'U0BOB0001', text: `Partner update${mark}` })
    .post('C0RANDOM01', { ts: tsAgo(6 * HOUR), user: 'U0BOB0001', text: `Random chat${mark}` })
    .post('D0DIRECT01', { ts: tsAgo(HOUR), user: 'U0BOB0001', text: `Direct${mark}` });
  return fake;
}
