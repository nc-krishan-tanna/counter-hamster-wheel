/**
 * Drive feeds (W3, W4; BR2.4, BR2.5, BR2.7, BR3.1 to BR3.5). The chosen folder scopes resolve at
 * every call to one DriveFeed per document library or OneDrive. A feed with no delta token is read
 * from the start of its delta (a full listing); after that, from its token. Only files under a
 * chosen scope are reported, once, with the first chosen scope; a deleted item is a delete.
 */
import { ConnectorError, type ScopeSelection } from '../contract.ts';
import { graphGet, graphPages, graphUrl, linkPosition, path, withPosition } from './client.ts';
import { shortHash, type Budget, type MicrosoftCursor } from './cursor.ts';
import { isRefusal, MESSAGES, notSupported } from './errors.ts';
import { deltaPageSchema, drivePageSchema, driveItemSchema, type DriveItem } from './schemas.ts';
import type { Session } from './token.ts';

/** BR3.4: at most 20 libraries and OneDrives per connection. */
export const MAX_FEEDS = 20;
/** BR2.4: a file deeper than 50 levels under a chosen folder is outside it. */
export const MAX_ANCESTRY = 50;
const GRAPH_MAX_PAGE = 200;

/** DriveFeed (entities.md). */
export interface DriveFeed {
  driveId: string;
  /** The drive's key in the cursor: an 8-character hash of its id. */
  key: string;
  /** The first chosen scope covering the whole drive (site, library or OneDrive). */
  whole: string | null;
  /** Chosen folders on this drive: item id to scope id. */
  folders: Map<string, string>;
  /** Every chosen scope served by this feed, in the order chosen. */
  scopeIds: string[];
}

export const fileExternalId = (driveId: string, itemId: string) => `file:${driveId}:${itemId}`;

const unreachable = (scopeId: string) => notSupported(MESSAGES.unreachable(scopeId));

/** BR3.5: a 404, or a 403 with every permission present, for a chosen scope names it. */
export async function reachable<T>(scopeId: string, read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (isRefusal(error, 404) || isRefusal(error, 403)) throw unreachable(scopeId);
    throw error;
  }
}

/** BR2.7: the folder scopes as feeds, one per drive; more than 20 is refused (BR3.4). */
export async function resolveFeeds(
  s: Session,
  scopes: readonly ScopeSelection[],
): Promise<DriveFeed[]> {
  const feeds = new Map<string, DriveFeed>();
  const feed = (driveId: string, scopeId: string) => {
    let f = feeds.get(driveId);
    if (!f) {
      f = { driveId, key: shortHash(driveId), whole: null, folders: new Map(), scopeIds: [] };
      feeds.set(driveId, f);
    }
    if (!f.scopeIds.includes(scopeId)) f.scopeIds.push(scopeId);
    return f;
  };
  for (const { scopeId, kind } of scopes) {
    if (kind !== 'folder') continue;
    const [type, a, b] = scopeId.split(':');
    if (type === 'site' && a) {
      const drives = await reachable(scopeId, async () => {
        const found = [];
        for await (const page of graphPages(
          s,
          graphUrl(path`/sites/${a}/drives`, { $select: 'id,driveType' }),
          'site.drives',
          drivePageSchema,
        ))
          found.push(...page.value.filter((d) => d.driveType !== 'business'));
        return found;
      });
      for (const d of drives) {
        const f = feed(d.id, scopeId);
        f.whole ??= scopeId;
      }
    } else if ((type === 'library' || type === 'onedrive') && a) {
      const f = feed(a, scopeId);
      f.whole ??= scopeId;
    } else if (type === 'folder' && a && b) {
      const f = feed(a, scopeId);
      if (!f.folders.has(b)) f.folders.set(b, scopeId);
    } else throw unreachable(scopeId);
  }
  if (feeds.size > MAX_FEEDS) throw notSupported(MESSAGES.tooManyFeeds);
  return [...feeds.values()];
}

/**
 * BR2.4, BR2.5: the first chosen scope (in the order chosen) a drive item lies under, or null.
 * Parents seen in this call are remembered; others are looked up once.
 */
function scopeFinder(s: Session, scopes: readonly ScopeSelection[]) {
  const order = new Map(scopes.map((x, i) => [x.scopeId, i]));
  const parents = new Map<string, Promise<string | null> | string | null>();
  const parentOf = async (driveId: string, id: string): Promise<string | null> => {
    const key = `${driveId}\n${id}`;
    const known = parents.get(key);
    if (known !== undefined) return known;
    const found = (async () => {
      try {
        const item = await graphGet(
          s,
          graphUrl(path`/drives/${driveId}/items/${id}`, { $select: 'id,root,parentReference' }),
          'drive.item',
          driveItemSchema,
        );
        return item.root ? null : (item.parentReference?.id ?? null);
      } catch (error) {
        // A parent that is gone ends the walk on that branch.
        if (isRefusal(error, 404)) return null;
        throw error;
      }
    })();
    parents.set(key, found);
    return found;
  };

  return {
    seen(driveId: string, item: DriveItem) {
      parents.set(`${driveId}\n${item.id}`, item.root ? null : (item.parentReference?.id ?? null));
    },
    async scopeOf(feed: DriveFeed, item: DriveItem): Promise<string | null> {
      if (!item.file || item.folder || item.package || item.root) return null;
      const reached = feed.whole ? [feed.whole] : [];
      if (feed.folders.size > 0) {
        let id = item.parentReference?.id ?? null;
        for (let depth = 1; depth <= MAX_ANCESTRY && id; depth += 1) {
          const chosen = feed.folders.get(id);
          if (chosen) reached.push(chosen);
          id = depth < MAX_ANCESTRY ? await parentOf(feed.driveId, id) : null;
        }
      }
      reached.sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
      return reached[0] ?? null;
    },
  };
}

/**
 * Reads every feed's delta, from its token or from the start; true when all are read. Stops at
 * pageSize or 45 seconds with `fullListing` at the next unread page (BR3.4).
 */
export async function drivePass(
  s: Session,
  scopes: readonly ScopeSelection[],
  feeds: readonly DriveFeed[],
  cursor: MicrosoftCursor,
  budget: Budget,
): Promise<boolean> {
  const keys = new Set(feeds.map((f) => f.key));
  cursor.driveTokens = Object.fromEntries(
    Object.entries(cursor.driveTokens).filter(([key]) => keys.has(key)),
  );
  const finder = scopeFinder(s, scopes);
  const resume = cursor.fullListing;
  delete cursor.fullListing;

  for (
    let i = resume && resume.feedIndex < feeds.length ? resume.feedIndex : 0;
    i < feeds.length;
    i += 1
  ) {
    const feed = feeds[i] as DriveFeed;
    let position = resume?.feedIndex === i ? resume.skipToken : undefined;
    for (;;) {
      if (budget.full() || budget.late()) {
        cursor.fullListing = { feedIndex: i, ...(position ? { skipToken: position } : {}) };
        return false;
      }
      const known = cursor.driveTokens[feed.key];
      const url = withPosition(
        graphUrl(path`/drives/${feed.driveId}/root/delta`, {
          $top: Math.min(GRAPH_MAX_PAGE, budget.room()),
        }),
        position ?? known,
      );
      let page;
      try {
        page = await graphGet(s, url, 'drive.delta', deltaPageSchema);
      } catch (error) {
        // An expired token (410 resyncRequired), or a kept place Graph no longer accepts:
        // that feed is listed again from the start (BR3.1).
        if (isRefusal(error, 410) || (isRefusal(error, 400) && (position || known))) {
          cursor.driveTokens = Object.fromEntries(
            Object.entries(cursor.driveTokens).filter(([key]) => key !== feed.key),
          );
          position = undefined;
          continue;
        }
        if (isRefusal(error, 404) || isRefusal(error, 403))
          throw unreachable(feed.scopeIds[0] ?? feed.driveId);
        throw error;
      }
      budget.read();
      for (const item of page.value) finder.seen(feed.driveId, item);
      for (const item of page.value) {
        const externalId = fileExternalId(feed.driveId, item.id);
        // BR3.3: a delete only from a feed already listed; U8 ignores deletes it never stored.
        if (item.deleted) {
          if (known) budget.report({ type: 'delete', externalId });
          continue;
        }
        const scopeId = await finder.scopeOf(feed, item);
        if (scopeId) budget.report({ type: 'upsert', externalId, scopeId });
      }
      const next = page['@odata.nextLink'];
      const delta = page['@odata.deltaLink'];
      if (next) position = linkPosition(next);
      else if (delta) {
        cursor.driveTokens[feed.key] = linkPosition(delta);
        break;
      } else
        throw new ConnectorError(
          'unavailable',
          'Microsoft drive.delta answered in an unexpected shape',
        );
    }
  }
  return true;
}
