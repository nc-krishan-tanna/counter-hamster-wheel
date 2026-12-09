/**
 * Slack's Events API requests (W6; BR5.2 to BR5.4, NFR5.30, NFR5.31). The signature and age are
 * checked on the raw bytes before anything in the body is read; then Slack's address check is
 * answered with its challenge, and a message event names the one thread it changed.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { MAX_PUSH_CHANGES, type Change, type PushVerification } from '../contract.ts';
import { channelScopeId, counts, isChannelId, isTs, threadId, threadOf } from './schemas.ts';

/** BR5.2: an event older or newer than 5 minutes is refused. */
export const MAX_AGE_SECONDS = 300;
const PRINTABLE_CHALLENGE = /^[\x20-\x7e]{1,200}$/;

const invalid = (): PushVerification => ({ valid: false });

/** BR5.2, in the order of the security design; true only when every check passes. */
function signed(headers: Record<string, string>, body: Uint8Array, secret: string): boolean {
  if (!secret) return false;
  const ts = headers['x-slack-request-timestamp'] ?? '';
  if (!/^\d{1,12}$/.test(ts) || Math.abs(Date.now() / 1000 - Number(ts)) > MAX_AGE_SECONDS)
    return false;
  const signature = headers['x-slack-signature'] ?? '';
  if (!/^v0=[0-9a-f]{64}$/.test(signature)) return false;
  const expected = `v0=${createHmac('sha256', secret).update(`v0:${ts}:`).update(body).digest('hex')}`;
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  return a.length === b.length && timingSafeEqual(a, b);
}

const envelopeSchema = z.object({
  type: z.string(),
  challenge: z.unknown().optional(),
  event: z.unknown().optional(),
});
const inner = z.object({
  ts: z.string().optional(),
  thread_ts: z.string().optional(),
  subtype: z.string().optional(),
});
const messageEventSchema = inner.extend({
  type: z.literal('message'),
  channel: z.string(),
  deleted_ts: z.string().optional(),
  message: inner.optional(),
  previous_message: inner.extend({ reply_count: z.number().optional() }).optional(),
});

/** BR5.4: the one change a message event makes, or none. */
function changeOf(event: z.infer<typeof messageEventSchema>): Change | null {
  const { channel } = event;
  if (!isChannelId(channel)) return null;
  const scopeId = channelScopeId(channel);
  const up = (id: string | null): Change | null =>
    id ? { type: 'upsert', externalId: id, scopeId } : null;
  if (event.subtype === 'message_changed')
    return event.message ? up(threadOf(channel, event.message)) : null;
  if (event.subtype === 'message_deleted') {
    const previous = event.previous_message;
    const deleted = event.deleted_ts ?? previous?.ts;
    if (!isTs(deleted)) return null;
    if (previous?.thread_ts && previous.thread_ts !== deleted)
      return up(threadOf(channel, previous));
    if ((previous?.reply_count ?? 0) > 0) return up(threadId(channel, deleted));
    return { type: 'delete', externalId: threadId(channel, deleted), scopeId };
  }
  return counts(event) ? up(threadOf(channel, event)) : null;
}

export function verifyPush(
  headers: Record<string, string>,
  body: Uint8Array,
  secret: string,
): PushVerification {
  if (!signed(headers, body, secret)) return invalid();
  let envelope: z.infer<typeof envelopeSchema>;
  try {
    const parsed = envelopeSchema.safeParse(JSON.parse(Buffer.from(body).toString('utf8')));
    if (!parsed.success) return invalid();
    envelope = parsed.data;
  } catch {
    return invalid();
  }
  if (envelope.type === 'url_verification') {
    const challenge = envelope.challenge;
    if (typeof challenge !== 'string' || !PRINTABLE_CHALLENGE.test(challenge)) return invalid();
    return {
      valid: true,
      challengeResponse: { status: 200, contentType: 'text/plain', body: challenge },
      changes: [],
    };
  }
  const event =
    envelope.type === 'event_callback' ? messageEventSchema.safeParse(envelope.event) : null;
  const change = event?.success ? changeOf(event.data) : null;
  // NFR5.31: one event names at most one thread, well inside the contract's bound.
  return { valid: true, changes: (change ? [change] : []).slice(0, MAX_PUSH_CHANGES) };
}
