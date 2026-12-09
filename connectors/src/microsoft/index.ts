/**
 * The Microsoft 365 connector (U11; C4 as U8 built it): SharePoint and OneDrive files, chosen
 * Teams channels and group chats, and meeting transcripts of chosen organisers. It calls Microsoft
 * only through `ctx.fetch`, keeps nothing but an in-memory token cache, and never logs (BR6.2).
 */
import type { Change, ChangePage, Connector, ScopeSelection } from '../contract.ts';
import { chatPass } from './chats.ts';
import { graphGet, graphUrl } from './client.ts';
import { parseCredentials } from './credentials.ts';
import {
  decodeCursor,
  encodeCursor,
  scopesDigest,
  type Budget,
  type MicrosoftCursor,
} from './cursor.ts';
import { drivePass, resolveFeeds } from './drives.ts';
import { fetchDocument } from './fetch-document.ts';
import { authExpired, MESSAGES, notSupported } from './errors.ts';
import { manifest } from './manifest.ts';
import { meetPass } from './meetings.ts';
import { renew, subscribe, unsubscribe, verifyPush } from './push.ts';
import { userPageSchema } from './schemas.ts';
import { describeScopes } from './scopes.ts';
import { graphToken, missingFrom, openSession, type Session } from './token.ts';

export const LISTING_TIME_LIMIT_MS = 45_000;
/** BR3.4: at most 200 channel-kind scopes. */
export const MAX_CONVERSATION_SCOPES = 200;
const FULL_LOOKBACK_MS = 30 * 86_400_000;

/**
 * listChanges (W3 to W6; BR3.1 to BR3.7). A null or stale cursor starts a full listing with 30
 * days of Teams history; then each call reads the drive feeds, the chat pass and the transcript
 * pass in turn. A call stops at pageSize changes or 45 seconds with its place in the cursor; a
 * pass left part way is finished before the drives are read again.
 */
async function listChanges(
  s: Session,
  scopes: readonly ScopeSelection[],
  encoded: string | null,
  pageSize: number,
): Promise<ChangePage> {
  const started = Date.now();
  if (scopes.filter((x) => x.kind === 'channel').length > MAX_CONVERSATION_SCOPES)
    throw notSupported(MESSAGES.tooManyConversations);
  const feeds = await resolveFeeds(s, scopes);
  const digest = scopesDigest(scopes.map((x) => x.scopeId));
  const stale = decodeCursor(encoded);
  const cursor: MicrosoftCursor =
    stale && stale.scopesDigest === digest
      ? stale
      : {
          version: 1,
          phase: 'full',
          scopesDigest: digest,
          driveTokens: {},
          chatSince: new Date(started - FULL_LOOKBACK_MS).toISOString(),
          meetSince: new Date(started - FULL_LOOKBACK_MS).toISOString(),
        };

  const changes: Change[] = [];
  // The last change for an item in one call wins, in the place of its first one.
  const reported = new Map<string, number>();
  let pagesRead = 0;
  const budget: Budget = {
    started,
    report(change) {
      const at = reported.get(change.externalId);
      if (at === undefined) {
        reported.set(change.externalId, changes.length);
        changes.push(change);
      } else changes[at] = change;
    },
    full: () => changes.length >= pageSize,
    late: () => pagesRead > 0 && Date.now() - started >= LISTING_TIME_LIMIT_MS,
    read: () => void (pagesRead += 1),
    room: () => Math.max(1, pageSize - changes.length),
  };
  const done = (hasMore: boolean): ChangePage => ({
    changes,
    nextCursor: encodeCursor(cursor),
    hasMore,
  });

  const passRunning = cursor.chatPosition !== undefined || cursor.meetPosition !== undefined;
  if (!passRunning && !(await drivePass(s, scopes, feeds, cursor, budget))) return done(true);
  if (cursor.meetPosition === undefined && !(await chatPass(s, scopes, cursor, budget)))
    return done(true);
  if (!(await meetPass(s, scopes, cursor, budget))) return done(true);
  cursor.phase = 'incremental';
  return done(false);
}

export function createMicrosoftConnector(): Connector {
  return {
    manifest,

    async describeScopes(credentials, ctx) {
      return describeScopes(openSession(ctx, parseCredentials(credentials)));
    },

    /** W1 (BR1.2): a fresh token, never cached, so withdrawn consent always fails the test. */
    async testConnection(credentials, ctx) {
      const creds = parseCredentials(credentials);
      const s = openSession(ctx, creds, { useCache: false });
      const token = await graphToken(s);
      if (token.tid.toLowerCase() !== creds.tenantId) throw authExpired(MESSAGES.otherTenant);
      const missing = missingFrom(token.roles);
      if (missing.length > 0) throw authExpired(MESSAGES.consentMissing(missing));
      await graphGet(
        s,
        graphUrl('/users', { $top: 1, $select: 'id' }),
        'users.list',
        userPageSchema,
      );
      return { externalAccountId: token.tid.toLowerCase() };
    },

    async listChanges({ credentials, scopes, cursor, pageSize }, ctx) {
      return listChanges(openSession(ctx, parseCredentials(credentials)), scopes, cursor, pageSize);
    },

    async fetchDocument({ credentials, externalId }, ctx) {
      return fetchDocument(openSession(ctx, parseCredentials(credentials)), externalId);
    },

    async subscribe({ credentials, scopes, callbackUrl }, ctx) {
      return subscribe(openSession(ctx, parseCredentials(credentials)), scopes, callbackUrl);
    },

    async renew({ credentials, subscriptionId }, ctx) {
      return renew(openSession(ctx, parseCredentials(credentials)), subscriptionId);
    },

    async unsubscribe({ credentials, subscriptionId }, ctx) {
      return unsubscribe(openSession(ctx, parseCredentials(credentials)), subscriptionId);
    },

    async verifyPush({ query, body, secret }) {
      return verifyPush(query, body, secret);
    },
  };
}
