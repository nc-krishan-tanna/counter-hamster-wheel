/**
 * Drive push (W7; BR5.1 to BR5.6, NFR5.16, NFR5.17). One Drive change channel per folder or
 * shared-drive feed, opened as that feed's person, all carrying one random secret and lasting as
 * long as Google allows (up to a week). Channels cannot be extended, so `renew` asks U8 to
 * subscribe afresh (BR5.7). Transcripts have no push (BR5.5).
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { ConnectorError, PushVerification, ScopeSelection } from '../contract.ts';
import { getJson, post } from './client.ts';
import {
  decodeSubscription,
  encodeSubscription,
  fitsSubscriptionId,
  shortHash,
  type GoogleSubscription,
} from './cursor.ts';
import { isRefusal, MESSAGES, notSupported } from './errors.ts';
import { channelSchema, startPageTokenSchema } from './schemas.ts';
import { confirm, feedQuery, resolveFeeds, type Feed } from './subjects.ts';
import { tokenFor, type Session } from './token.ts';

/** Google's longest channel for changes: one week. */
export const CHANNEL_LIFETIME_MS = 604_800_000;
/** A resource id's usual length, to check the subscription id fits before opening anything. */
const RESOURCE_ID_ESTIMATE = 32;

function subscriptionOf(baseId: string, feeds: Feed[], resourceIds: string[], expiresAt: string) {
  const actAs = [...new Set(feeds.map((f) => f.actAs))];
  const sub: GoogleSubscription = {
    version: 1,
    baseId,
    channels: feeds.map((f, n) => ({
      feed: shortHash(f.key),
      actAs: actAs.indexOf(f.actAs),
      resourceId: resourceIds[n] ?? 'r'.repeat(RESOURCE_ID_ESTIMATE),
    })),
    actAs,
    expiresAt,
  };
  return encodeSubscription(sub);
}

async function stopChannel(s: Session, id: string, resourceId: string, actAs: string) {
  try {
    await post(
      s.ctx,
      {
        host: 'drive',
        path: '/drive/v3/channels/stop',
        json: { id, resourceId },
        token: await tokenFor(s, actAs),
      },
      'drive.channels.stop',
    );
  } catch (error) {
    // A channel Google no longer knows counts as stopped (BR5.3).
    if (!isRefusal(error, 404)) throw error;
  }
}

export async function subscribe(
  s: Session,
  scopes: readonly ScopeSelection[],
  callbackUrl: string,
) {
  const feeds = await resolveFeeds(s, scopes);
  if (feeds.length === 0) throw notSupported(MESSAGES.nothingToWatch);
  const secret = randomBytes(32).toString('base64url');
  const baseId = randomBytes(8).toString('base64url').slice(0, 10);
  const placeholder = new Date().toISOString();
  // BR5.6: checked before any channel opens.
  if (!fitsSubscriptionId(subscriptionOf(baseId, feeds, [], placeholder)))
    throw notSupported(MESSAGES.tooManyChannels);

  const opened: { id: string; resourceId: string; actAs: string; expiration: number }[] = [];
  const stopOpened = () =>
    Promise.all(
      opened.map((c) => stopChannel(s, c.id, c.resourceId, c.actAs).catch(() => undefined)),
    );
  try {
    for (const [n, feed] of feeds.entries()) {
      const token = await tokenFor(s, feed.actAs);
      const start = await getJson(
        s.ctx,
        { host: 'drive', path: '/drive/v3/changes/startPageToken', query: feedQuery(feed), token },
        'drive.changes.getStartPageToken',
        startPageTokenSchema,
      );
      const id = `${baseId}-${n}`;
      const asked = Date.now() + CHANNEL_LIFETIME_MS;
      const channel = await getJson(
        s.ctx,
        {
          host: 'drive',
          path: '/drive/v3/changes/watch',
          method: 'POST',
          query: { pageToken: start.startPageToken, ...feedQuery(feed) },
          json: { id, type: 'web_hook', address: callbackUrl, token: secret, expiration: asked },
          token,
        },
        'drive.changes.watch',
        channelSchema,
      );
      opened.push({
        id,
        resourceId: channel.resourceId,
        actAs: feed.actAs,
        expiration: channel.expiration ? Number(channel.expiration) : asked,
      });
    }
  } catch (error) {
    await stopOpened();
    throw error;
  }

  const expiresAt = new Date(Math.min(...opened.map((c) => c.expiration))).toISOString();
  const subscriptionId = subscriptionOf(
    baseId,
    feeds,
    opened.map((c) => c.resourceId),
    expiresAt,
  );
  if (!fitsSubscriptionId(subscriptionId)) {
    await stopOpened();
    throw notSupported(MESSAGES.tooManyChannels);
  }
  return { subscriptionId, expiresAt, secret };
}

/** BR5.3: stops every channel; a bad id stops nothing; another failure is thrown at the end. */
export async function unsubscribe(s: Session, subscriptionId: string) {
  const sub = decodeSubscription(subscriptionId);
  if (!sub) return;
  let failure: ConnectorError | undefined;
  for (const [n, channel] of sub.channels.entries()) {
    const actAs = sub.actAs[channel.actAs];
    // Someone who left the Workspace cannot be acted as; their channel ends at its own expiry.
    if (!actAs || !(await confirm(s, actAs))) continue;
    try {
      await stopChannel(s, `${sub.baseId}-${n}`, channel.resourceId, actAs);
    } catch (error) {
      failure ??= error as ConnectorError;
    }
  }
  if (failure) throw failure;
}

/** BR5.4: valid only when Google repeats the secret, compared in constant time. */
export function verifyPush(headers: Record<string, string>, secret: string): PushVerification {
  const token = Object.entries(headers).find(
    ([name]) => name.toLowerCase() === 'x-goog-channel-token',
  )?.[1];
  if (!token) return { valid: false };
  const given = Buffer.from(token);
  const expected = Buffer.from(secret);
  return {
    valid: given.length === expected.length && timingSafeEqual(given, expected),
  };
}
