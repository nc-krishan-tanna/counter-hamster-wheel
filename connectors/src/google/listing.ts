/**
 * listChanges (W3, W4; BR2.3, BR2.4, BR3.1 to BR3.5, NFR4.12). A null or stale cursor starts a full
 * listing: fresh change tokens for every feed first, then each feed's files page by page, then the
 * transcript pass. After that, each call reads every feed's changes, then transcripts. A call stops
 * at `pageSize` changes or 45 seconds with its place in the cursor.
 *
 * A Drive file's externalId is `file:<person read as>:<fileId>`: fetchDocument receives no scopes,
 * so the id must say whom to read it as (a folder's owner, a drive's member; BR2.6).
 */
import type { Change, ChangePage, ScopeSelection } from '../contract.ts';
import { getJson, path } from './client.ts';
import {
  decodeCursor,
  encodeCursor,
  scopesDigest,
  shortHash,
  type GoogleCursor,
} from './cursor.ts';
import { isRefusal } from './errors.ts';
import { meetPass, type Budget } from './meet.ts';
import {
  changeListSchema,
  fileListSchema,
  MIME_FOLDER,
  MIME_SHORTCUT,
  parentsSchema,
  startPageTokenSchema,
  type DriveFileView,
} from './schemas.ts';
import { feedQuery, FILE_FIELDS, resolveFeeds, type Feed } from './subjects.ts';
import { tokenFor, type Session } from './token.ts';

export const LISTING_TIME_LIMIT_MS = 45_000;
/** BR2.3: a file deeper than 50 levels under a chosen folder is outside it. */
export const MAX_ANCESTRY = 50;
const FULL_LOOKBACK_MS = 30 * 86_400_000;
const GOOGLE_MAX_PAGE = 1_000;

export const fileExternalId = (actAs: string, fileId: string) => `file:${actAs}:${fileId}`;

async function startToken(s: Session, feed: Feed) {
  const answer = await getJson(
    s.ctx,
    {
      host: 'drive',
      path: '/drive/v3/changes/startPageToken',
      query: feedQuery(feed),
      token: await tokenFor(s, feed.actAs),
    },
    'drive.changes.getStartPageToken',
    startPageTokenSchema,
  );
  return answer.startPageToken;
}

/** The ancestry walk gave up at the time limit; the file is handled again in the next call. */
const STOPPED = Symbol('stopped');

/**
 * BR2.3, BR2.4: the first chosen scope (in the order chosen) this feed's file lies under. `stop` is
 * asked before each parents lookup, so a slow walk ends at the time limit.
 */
function scopeFinder(s: Session, scopes: readonly ScopeSelection[], stop: () => boolean) {
  const parentsOf = new Map<string, Promise<string[]>>();
  const order = new Map(scopes.map((x, i) => [x.scopeId, i]));
  const parents = (feed: Feed, id: string) => {
    let found = parentsOf.get(`${feed.actAs}\n${id}`);
    if (!found) {
      found = (async () => {
        try {
          const answer = await getJson(
            s.ctx,
            {
              host: 'drive',
              path: path`/drive/v3/files/${id}`,
              query: { fields: 'parents', supportsAllDrives: true },
              token: await tokenFor(s, feed.actAs),
            },
            'drive.files.get',
            parentsSchema,
          );
          return answer.parents ?? [];
        } catch (error) {
          // A folder this person cannot open ends the walk on that branch.
          if (isRefusal(error, 404) || isRefusal(error, 403)) return [];
          throw error;
        }
      })();
      parentsOf.set(`${feed.actAs}\n${id}`, found);
    }
    return found;
  };

  return async (feed: Feed, file: DriveFileView): Promise<string | null | typeof STOPPED> => {
    if (file.mimeType === MIME_FOLDER || file.mimeType === MIME_SHORTCUT) return null;
    if (feed.driveId) return file.driveId === feed.driveId ? (feed.scopeIds[0] ?? null) : null;
    const chosen = new Set(feed.folderIds);
    const reached: string[] = [];
    const visited = new Set<string>();
    let level = file.parents ?? [];
    for (let depth = 1; depth <= MAX_ANCESTRY && level.length > 0; depth += 1) {
      const next: string[] = [];
      for (const id of level) {
        if (visited.has(id)) continue;
        visited.add(id);
        if (chosen.has(id)) reached.push(`folder:${id}`);
        if (depth < MAX_ANCESTRY) {
          if (stop()) return STOPPED;
          next.push(...(await parents(feed, id)));
        }
      }
      level = next;
    }
    reached.sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
    return reached[0] ?? null;
  };
}

export async function listChanges(
  s: Session,
  scopes: readonly ScopeSelection[],
  encoded: string | null,
  pageSize: number,
): Promise<ChangePage> {
  const started = Date.now();
  const digest = scopesDigest(scopes.map((x) => x.scopeId));
  const feeds = await resolveFeeds(s, scopes);
  const stale = decodeCursor(encoded);
  const cursor: GoogleCursor =
    stale && stale.scopesDigest === digest
      ? stale
      : {
          version: 1,
          phase: 'full',
          scopesDigest: digest,
          feedTokens: {},
          fullListing: { feedIndex: 0 },
          meetSince: new Date(started - FULL_LOOKBACK_MS).toISOString(),
        };

  // BR3.1: a fresh change position for every feed before listing, so no edit is lost.
  const tokens: Record<string, string> = {};
  const joined: string[] = [];
  for (const feed of feeds) {
    const key = shortHash(feed.key);
    const known = cursor.feedTokens[key];
    if (!known) joined.push(key);
    tokens[key] = known ?? (await startToken(s, feed));
  }
  cursor.feedTokens = tokens;
  // A feed that joined after the full listing (say a folder's owner changed) is listed in full too.
  if (joined.length > 0 && cursor.phase === 'incremental') {
    cursor.phase = 'full';
    cursor.fullListing = { feedIndex: 0 };
    cursor.fullFeeds = joined;
  } else if (joined.length > 0 && cursor.fullFeeds) cursor.fullFeeds.push(...joined);
  const byKey = new Map(feeds.map((f) => [shortHash(f.key), f]));
  const listed = cursor.fullFeeds ? cursor.fullFeeds.map((k) => byKey.get(k)) : feeds;

  const changes: Change[] = [];
  // The last change for a file in one call wins, in the place of its first one.
  const reported = new Map<string, number>();
  let pagesRead = 0;
  let handled = 0;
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
    // Every call reads at least one page, so a slow Google still makes progress.
    late: () => pagesRead > 0 && Date.now() - started >= LISTING_TIME_LIMIT_MS,
    read: () => void (pagesRead += 1),
  };
  const room = () => Math.min(GOOGLE_MAX_PAGE, Math.max(1, pageSize - changes.length));
  const done = (hasMore: boolean): ChangePage => ({
    changes,
    nextCursor: encodeCursor(cursor),
    hasMore,
  });
  // Within a page the time limit is checked per item and per parents lookup; the first item of a
  // call always finishes, so every call makes progress.
  const stopNow = () =>
    handled > 0 && (budget.full() || Date.now() - started >= LISTING_TIME_LIMIT_MS);
  const scopeOf = scopeFinder(s, scopes, stopNow);

  /**
   * Handles a page's items from where an earlier call stopped on the same page. Returns false when
   * it stopped part way; `pageResume` then says how to pick the page up again.
   */
  async function handlePage<T>(
    feedKey: string,
    size: number,
    items: readonly T[],
    idOf: (item: T) => string,
    handle: (item: T) => Promise<boolean>,
  ): Promise<boolean> {
    const resume = cursor.pageResume?.feed === feedKey ? cursor.pageResume : undefined;
    if (resume) delete cursor.pageResume;
    const before = resume && items[resume.done - 1];
    // Skip only when the page is the one left part way; otherwise handle it all again (idempotent).
    let i = resume && before !== undefined && idOf(before) === resume.last ? resume.done : 0;
    for (; i < items.length; i += 1) {
      const item = items[i] as T;
      if (stopNow() || !(await handle(item))) {
        const last = items[i - 1];
        if (i > 0 && last !== undefined)
          cursor.pageResume = { feed: feedKey, size, done: i, last: idOf(last) };
        return false;
      }
      handled += 1;
    }
    return true;
  }

  // W3 step 4: the full listing, one feed and one Google page at a time.
  for (;;) {
    const listing = cursor.fullListing;
    if (cursor.phase !== 'full' || !listing || listing.feedIndex >= listed.length) break;
    const feed = listed[listing.feedIndex];
    if (!feed) {
      // A feed that joined later and has gone again.
      cursor.fullListing = { feedIndex: listing.feedIndex + 1 };
      continue;
    }
    if (budget.full() || budget.late()) return done(true);
    const key = shortHash(feed.key);
    const size = cursor.pageResume?.feed === key ? cursor.pageResume.size : room();
    const page = await getJson(
      s.ctx,
      {
        host: 'drive',
        path: '/drive/v3/files',
        query: {
          q: 'trashed = false',
          corpora: feed.driveId ? 'drive' : 'user',
          ...feedQuery(feed),
          fields: `nextPageToken,files(${FILE_FIELDS})`,
          pageSize: size,
          pageToken: listing.pageToken,
        },
        token: await tokenFor(s, feed.actAs),
      },
      'drive.files.list',
      fileListSchema,
    );
    budget.read();
    const finished = await handlePage(
      key,
      size,
      page.files,
      (file) => file.fileId,
      async (file) => {
        const scopeId = file.trashed ? null : await scopeOf(feed, file);
        if (scopeId === STOPPED) return false;
        if (scopeId)
          budget.report({
            type: 'upsert',
            externalId: fileExternalId(feed.actAs, file.fileId),
            scopeId,
          });
        return true;
      },
    );
    if (!finished) return done(true);
    cursor.fullListing = page.nextPageToken
      ? { feedIndex: listing.feedIndex, pageToken: page.nextPageToken }
      : { feedIndex: listing.feedIndex + 1 };
  }

  // W4 step 2: each feed's changes from its token (skipped while a transcript pass is running).
  if (cursor.phase === 'incremental' && cursor.meetPosition === undefined) {
    for (const feed of feeds) {
      const key = shortHash(feed.key);
      for (;;) {
        if (budget.full() || budget.late()) return done(true);
        const size = cursor.pageResume?.feed === key ? cursor.pageResume.size : room();
        const page = await getJson(
          s.ctx,
          {
            host: 'drive',
            path: '/drive/v3/changes',
            query: {
              pageToken: cursor.feedTokens[key],
              pageSize: size,
              includeRemoved: true,
              ...feedQuery(feed),
              fields: `nextPageToken,newStartPageToken,changes(fileId,removed,file(${FILE_FIELDS}))`,
            },
            token: await tokenFor(s, feed.actAs),
          },
          'drive.changes.list',
          changeListSchema,
        );
        budget.read();
        const finished = await handlePage(
          key,
          size,
          page.changes,
          (change) => change.fileId,
          async (change) => {
            const externalId = fileExternalId(feed.actAs, change.fileId);
            // BR3.3: Google no longer says where a removed file was; U8 ignores unknown deletes.
            if (change.removed || !change.file || change.file.trashed)
              budget.report({ type: 'delete', externalId });
            else {
              const scopeId = await scopeOf(feed, change.file);
              if (scopeId === STOPPED) return false;
              if (scopeId) budget.report({ type: 'upsert', externalId, scopeId });
            }
            return true;
          },
        );
        // The token stays on this page until it is handled in full.
        if (!finished) return done(true);
        if (page.nextPageToken) cursor.feedTokens[key] = page.nextPageToken;
        else {
          if (page.newStartPageToken) cursor.feedTokens[key] = page.newStartPageToken;
          break;
        }
      }
    }
    cursor.meetPosition = 0;
  }

  // W5: the transcript pass, then the full listing (if any) is over.
  if (!(await meetPass(s, scopes, cursor, budget))) return done(true);
  cursor.phase = 'incremental';
  delete cursor.fullListing;
  delete cursor.fullFeeds;
  return done(false);
}
