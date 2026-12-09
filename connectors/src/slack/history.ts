/**
 * listChanges (W3, W4; BR3.1 to BR3.7, BR2.2, NFR4.14). A null or stale cursor starts a full pass
 * over the last 30 days of every chosen channel; later passes read at least the last 7 days (back
 * to the last pass after an outage) and report each thread new, edited or replied to since the
 * last pass, with 10 minutes of overlap. A call stops at pageSize changes or 45 seconds with its
 * place in the cursor; the next call resumes there.
 */
import type { Change, ChangePage, ScopeSelection } from '../contract.ts';
import { slackCall, type Session } from './client.ts';
import {
  checkPageCursor,
  decodeCursor,
  encodeCursor,
  scopesDigest,
  type SlackCursor,
} from './cursor.ts';
import { channelError, isRefusal, MESSAGES, notSupported } from './errors.ts';
import {
  channelScopeId,
  counts,
  historyPageSchema,
  isChannelId,
  joinSchema,
  threadOf,
  type SlackMessage,
} from './schemas.ts';

export const LISTING_TIME_LIMIT_MS = 45_000;
/** BR2.2: at most 50 chosen channels. */
export const MAX_CHANNELS = 50;
/** Slack's largest history page for an internal app (tech-stack Risks). */
export const HISTORY_LIMIT = 999;
const FULL_WINDOW_MS = 30 * 86_400_000;
const CHECK_WINDOW_MS = 7 * 86_400_000;
const OVERLAP_MS = 10 * 60_000;

/** Slack's `oldest`/`latest` form for a time. */
const tsAt = (ms: number) => `${Math.floor(ms / 1000)}.000000`;
const tsTime = (ts: string | undefined) => (ts ? Number(ts) * 1000 : 0);

/** The chosen channel ids, sorted; a scope that is not a Slack channel is refused. */
export function chosenChannels(scopes: readonly ScopeSelection[]): string[] {
  const ids = new Set<string>();
  for (const s of scopes) {
    const id = s.scopeId.startsWith('channel:') ? s.scopeId.slice('channel:'.length) : '';
    if (s.kind !== 'channel' || !isChannelId(id)) throw notSupported(MESSAGES.notAChannel);
    ids.add(id);
  }
  if (ids.size > MAX_CHANNELS) throw notSupported(MESSAGES.tooManyChannels);
  return [...ids].sort();
}

/**
 * Runs a read of a chosen channel; when Slack says the app is not in it, joins once and reads
 * again (BR3.6). A failed join names the channel (BR3.5).
 */
export async function inChannel<T>(
  s: Session,
  channel: string,
  read: () => Promise<T>,
): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (!isRefusal(error, 'not_in_channel')) throw channelError(error, channel);
  }
  try {
    await slackCall(s, 'conversations.join', { channel }, joinSchema);
  } catch (error) {
    if (isRefusal(error, 'method_not_supported_for_channel_type'))
      throw notSupported(MESSAGES.invitePrivate(channel));
    const gone = channelError(error, channel);
    if (gone !== error) throw gone;
    if (isRefusal(error)) throw notSupported(MESSAGES.joinFailed(channel, error.slackCode));
    throw error;
  }
  try {
    return await read();
  } catch (error) {
    throw channelError(error, channel);
  }
}

/** The cursor this call works from: the stored pass, a new pass, or a full listing (BR3.1). */
function startingCursor(encoded: string | null, digest: string, now: number): SlackCursor {
  const stored = decodeCursor(encoded);
  const fresh: SlackCursor = {
    v: 1,
    scopesDigest: digest,
    phase: 'full',
    passStartedAt: new Date(now).toISOString(),
  };
  if (!stored || stored.scopesDigest !== digest) return fresh;
  const last = Date.parse(
    stored.phase === 'incremental' ? (stored.since ?? '') : stored.passStartedAt,
  );
  if (!Number.isFinite(last) || now - last > FULL_WINDOW_MS) return fresh;
  if (stored.position) return stored;
  return { ...stored, passStartedAt: new Date(now).toISOString(), position: { index: 0 } };
}

export async function listChanges(
  s: Session,
  scopes: readonly ScopeSelection[],
  encoded: string | null,
  pageSize: number,
): Promise<ChangePage> {
  const started = Date.now();
  const channels = chosenChannels(scopes);
  const cursor = startingCursor(encoded, scopesDigest(scopes.map((x) => x.scopeId)), started);
  const passStart = Date.parse(cursor.passStartedAt);
  const full = cursor.phase === 'full';
  const cutoff = full ? passStart - FULL_WINDOW_MS : Date.parse(cursor.since ?? '') - OVERLAP_MS;
  const windowStart = full
    ? passStart - FULL_WINDOW_MS
    : Math.max(passStart - FULL_WINDOW_MS, Math.min(passStart - CHECK_WINDOW_MS, cutoff));

  const changes: Change[] = [];
  const seen = new Set<string>();
  const room = () => Math.max(1, pageSize - changes.length);
  /** The threads a page reports that this call has not reported yet (BR3.2, BR3.3, BR3.7). */
  const reported = (channel: string, messages: readonly SlackMessage[]) => {
    const ids: string[] = [];
    for (const m of messages) {
      if (!counts(m)) continue;
      const latest = Math.max(tsTime(m.ts), tsTime(m.edited?.ts), tsTime(m.latest_reply));
      if (!full && latest <= cutoff) continue;
      const id = threadOf(channel, m);
      if (id && !seen.has(id) && !ids.includes(id)) ids.push(id);
    }
    return ids;
  };

  let position = cursor.position ?? { index: 0 };
  let pages = 0;
  const page = (hasMore: boolean): ChangePage => ({
    changes,
    nextCursor: encodeCursor(
      hasMore
        ? { ...cursor, position }
        : {
            v: 1,
            scopesDigest: cursor.scopesDigest,
            phase: 'incremental',
            since: cursor.passStartedAt,
            passStartedAt: cursor.passStartedAt,
          },
    ),
    hasMore,
  });

  while (position.index < channels.length) {
    const channel = channels[position.index];
    if (!channel) break;
    const read = (limit: number) =>
      inChannel(s, channel, () =>
        slackCall(
          s,
          'conversations.history',
          { channel, oldest: tsAt(windowStart), limit, cursor: position.pageCursor },
          historyPageSchema,
        ),
      );
    let { body } = await read(full ? Math.min(HISTORY_LIMIT, room()) : HISTORY_LIMIT);
    let ids = reported(channel, body.messages);
    // A page holding more changes than fit is read again, smaller (BR3.4; U8 takes 500 a page).
    if (ids.length > room()) {
      ({ body } = await read(room()));
      ids = reported(channel, body.messages);
    }
    pages += 1;
    for (const id of ids) {
      seen.add(id);
      changes.push({ type: 'upsert', externalId: id, scopeId: channelScopeId(channel) });
    }
    const next = body.response_metadata?.next_cursor;
    position = next
      ? { index: position.index, pageCursor: checkPageCursor(next) }
      : { index: position.index + 1 };
    if (position.index >= channels.length) break;
    if (changes.length >= pageSize || (pages > 0 && Date.now() - started >= LISTING_TIME_LIMIT_MS))
      return page(true);
  }
  return page(false);
}
