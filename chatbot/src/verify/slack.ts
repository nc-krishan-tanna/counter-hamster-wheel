/**
 * Slack's request check (SD1 step 3, BR5.5): `X-Slack-Request-Timestamp` within 5 minutes and
 * `v0=` + HMAC-SHA256(`v0:{ts}:{rawBody}`) against each of the organisation's signing secrets,
 * compared in constant time. The link is the one whose secret matched and whose workspace id
 * equals the body's `team_id` (`team.id` for a click). `url_verification` needs the signature only.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Link } from '../types.ts';

export const SLACK_MAX_AGE_S = 300;

export const slackSignature = (secret: string, timestamp: string, rawBody: Buffer | string) =>
  `v0=${createHmac('sha256', secret).update(`v0:${timestamp}:`).update(rawBody).digest('hex')}`;

const sameSignature = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

export type SlackVerdict =
  | { ok: true; kind: 'url_verification'; challenge: string }
  | { ok: true; kind: 'event' | 'interaction'; link: Link; payload: Record<string, unknown> }
  | { ok: false; reason: 'signature' | 'timestamp' | 'workspace' | 'body' };

const header = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export function verifySlack(input: {
  kind: 'events' | 'interactions';
  links: Link[];
  headers: Record<string, string | string[] | undefined>;
  rawBody: Buffer;
  nowMs: number;
}): SlackVerdict {
  const ts = header(input.headers['x-slack-request-timestamp']);
  const given = header(input.headers['x-slack-signature']);
  if (!ts || !given || !/^\d{1,12}$/.test(ts)) return { ok: false, reason: 'signature' };
  if (Math.abs(input.nowMs / 1000 - Number(ts)) > SLACK_MAX_AGE_S)
    return { ok: false, reason: 'timestamp' };

  // Fail closed: a link without a signing secret never matches (an empty key is forgeable).
  const matching = input.links.filter(
    (l) =>
      !!l.credentials.signingSecret &&
      sameSignature(given, slackSignature(l.credentials.signingSecret, ts, input.rawBody)),
  );
  if (matching.length === 0) return { ok: false, reason: 'signature' };

  let payload: Record<string, unknown>;
  try {
    const text = input.rawBody.toString('utf8');
    payload =
      input.kind === 'interactions'
        ? (JSON.parse(new URLSearchParams(text).get('payload') ?? '') as Record<string, unknown>)
        : (JSON.parse(text) as Record<string, unknown>);
  } catch {
    return { ok: false, reason: 'body' };
  }
  if (payload.type === 'url_verification' && typeof payload.challenge === 'string')
    return { ok: true, kind: 'url_verification', challenge: payload.challenge };

  const team =
    input.kind === 'interactions'
      ? (payload.team as { id?: unknown } | undefined)?.id
      : payload.team_id;
  const link = matching.find((l) => l.externalWorkspaceId === team);
  if (!link) return { ok: false, reason: 'workspace' };
  return { ok: true, kind: input.kind === 'events' ? 'event' : 'interaction', link, payload };
}
