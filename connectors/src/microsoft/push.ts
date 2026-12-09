/**
 * Graph change notifications (W8; BR5.1 to BR5.5, NFR5.23, NFR5.25). One subscription per drive
 * feed on the drive's root, all carrying one random secret as `clientState`, each lasting 42,300
 * minutes (Graph's longest for drive items). Teams conversations and transcripts are read by the
 * scheduled listing only. Graph checks the callback with a `validationToken` query, which
 * verifyPush echoes.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { ConnectorError, type PushVerification, type ScopeSelection } from '../contract.ts';
import { graphGet, graphSend, graphUrl, path } from './client.ts';
import { decodeSubscription, encodeSubscription, isGuid } from './cursor.ts';
import { resolveFeeds } from './drives.ts';
import { isRefusal, MESSAGES, notSupported } from './errors.ts';
import { notificationSchema, subscriptionSchema } from './schemas.ts';
import type { Session } from './token.ts';

export const SUBSCRIPTION_LIFETIME_MS = 42_300 * 60_000;
/** BR5.5: at most ten subscriptions per connection. */
export const MAX_PUSH_FEEDS = 10;
const MAX_VALIDATION_TOKEN = 1_024;

const expiry = () => new Date(Date.now() + SUBSCRIPTION_LIFETIME_MS).toISOString();
const earliest = (dates: readonly string[]) =>
  new Date(Math.min(...dates.map((d) => Date.parse(d)))).toISOString();

/** Deletes one subscription; one Graph no longer knows counts as deleted (BR5.3). */
async function remove(s: Session, id: string) {
  try {
    await graphSend(
      s,
      graphUrl(path`/subscriptions/${id}`),
      { method: 'DELETE' },
      'subscription.delete',
    );
  } catch (error) {
    if (!isRefusal(error, 404)) throw error;
  }
}

/** BR5.1: one subscription per feed; a failure deletes those made and is thrown. */
export async function subscribe(
  s: Session,
  scopes: readonly ScopeSelection[],
  callbackUrl: string,
) {
  const feeds = await resolveFeeds(s, scopes);
  if (feeds.length === 0) throw notSupported(MESSAGES.nothingToWatch);
  if (feeds.length > MAX_PUSH_FEEDS) throw notSupported(MESSAGES.tooManyForPush);
  const secret = randomBytes(32).toString('base64url');
  const made: { id: string; expirationDateTime: string }[] = [];
  try {
    for (const feed of feeds) {
      made.push(
        await graphGet(
          s,
          graphUrl('/subscriptions'),
          'subscription.create',
          subscriptionSchema,
          undefined,
          {
            method: 'POST',
            json: {
              changeType: 'updated',
              notificationUrl: callbackUrl,
              resource: path`/drives/${feed.driveId}/root`,
              expirationDateTime: expiry(),
              clientState: secret,
            },
          },
        ),
      );
      // The compact subscription id carries GUIDs only (BR5.5).
      if (!isGuid(made.at(-1)?.id ?? ''))
        throw new ConnectorError('unavailable', 'Microsoft gave a subscription id U11 cannot keep');
    }
  } catch (error) {
    await Promise.all(made.map((m) => remove(s, m.id).catch(() => undefined)));
    throw error;
  }
  const expiresAt = earliest(made.map((m) => m.expirationDateTime));
  const subscriptionId = encodeSubscription({
    graphSubscriptionIds: made.map((m) => m.id),
    expiresAt,
  });
  return { subscriptionId, expiresAt, secret };
}

/** BR5.2: extends each; one Graph no longer knows means "subscribe afresh". */
export async function renew(s: Session, subscriptionId: string) {
  const sub = decodeSubscription(subscriptionId);
  if (!sub) throw notSupported(MESSAGES.badSubscription);
  const granted: string[] = [];
  for (const id of sub.graphSubscriptionIds) {
    try {
      const renewed = await graphGet(
        s,
        graphUrl(path`/subscriptions/${id}`),
        'subscription.update',
        subscriptionSchema,
        undefined,
        { method: 'PATCH', json: { expirationDateTime: expiry() } },
      );
      granted.push(renewed.expirationDateTime);
    } catch (error) {
      if (isRefusal(error, 404)) throw notSupported(MESSAGES.subscriptionGone);
      throw error;
    }
  }
  return { expiresAt: earliest(granted) };
}

/** BR5.3: deletes each; an id that cannot be read deletes nothing (NFR5.25). */
export async function unsubscribe(s: Session, subscriptionId: string) {
  const sub = decodeSubscription(subscriptionId);
  if (!sub) return;
  for (const id of sub.graphSubscriptionIds) await remove(s, id);
}

const PRINTABLE = /^[\x20-\x7e]+$/;

function sameSecret(given: string | undefined, secret: string) {
  if (given === undefined) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** BR5.4: the handshake echo, or a notification whose every clientState is the secret. */
export function verifyPush(
  query: Record<string, string>,
  body: Uint8Array,
  secret: string,
): PushVerification {
  if (Object.hasOwn(query, 'validationToken')) {
    const token = query.validationToken ?? '';
    if (token.length > MAX_VALIDATION_TOKEN || !PRINTABLE.test(token)) return { valid: false };
    return {
      valid: true,
      challengeResponse: { status: 200, contentType: 'text/plain', body: token },
    };
  }
  if (!secret) return { valid: false };
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(body).toString('utf8'));
  } catch {
    return { valid: false };
  }
  const checked = notificationSchema.safeParse(parsed);
  if (!checked.success) return { valid: false };
  return { valid: checked.data.value.every((n) => sameSecret(n.clientState, secret)) };
}
