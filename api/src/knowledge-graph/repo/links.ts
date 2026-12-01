/**
 * Typed links (entity Link; BR3.1 to BR3.4, BR4.2, BR8.3, BR8.4). Live links are those with no
 * removing version; traversal uses the two partial live-link indexes, one query per depth.
 */
import { sql } from 'kysely';
import type { OrgTransaction } from '../../db/with-organisation.ts';
import { currentOrganisation } from '../../repo/current-organisation.ts';

export interface LinkRow {
  linkId: string;
  fromItemId: string;
  toItemId: string;
  linkType: string;
}

const linkColumns = [
  'l.link_id as linkId',
  'l.from_item_id as fromItemId',
  'l.to_item_id as toItemId',
  'l.link_type as linkType',
] as const;

/** Live links touching any of `itemIds`, with the other end's status. */
async function liveLinksTouching(trx: OrgTransaction, itemIds: string[]) {
  if (itemIds.length === 0) return [];
  const { rows } = await sql<LinkRow & { fromStatus: string; toStatus: string }>`
    SELECT l.link_id AS "linkId", l.from_item_id AS "fromItemId", l.to_item_id AS "toItemId",
           l.link_type AS "linkType", fi.status AS "fromStatus", ti.status AS "toStatus"
      FROM links l
      JOIN items fi ON fi.item_id = l.from_item_id
      JOIN items ti ON ti.item_id = l.to_item_id
     WHERE l.removed_in_version_id IS NULL
       AND l.organisation_id = ${currentOrganisation()}
       AND (l.from_item_id = ANY(${itemIds}::uuid[]) OR l.to_item_id = ANY(${itemIds}::uuid[]))
  `.execute(trx);
  return rows;
}

/**
 * BR8.3: items one (or two) live links away, in both directions; archived items are left out
 * unless asked for. `itemIds` lists the neighbours found, never the start items.
 */
export async function neighbours(
  trx: OrgTransaction,
  start: string[],
  depth: 1 | 2,
  options: { includeArchived?: boolean } = {},
): Promise<{ links: LinkRow[]; itemIds: string[] }> {
  const seen = new Set(start);
  const found: string[] = [];
  const links = new Map<string, LinkRow>();
  let frontier = start;
  for (let level = 0; level < depth && frontier.length > 0; level += 1) {
    const next: string[] = [];
    for (const l of await liveLinksTouching(trx, frontier)) {
      const fromSide = frontier.includes(l.fromItemId);
      const other = fromSide ? l.toItemId : l.fromItemId;
      const otherStatus = fromSide ? l.toStatus : l.fromStatus;
      if (otherStatus === 'archived' && !options.includeArchived) continue;
      links.set(l.linkId, {
        linkId: l.linkId,
        fromItemId: l.fromItemId,
        toItemId: l.toItemId,
        linkType: l.linkType,
      });
      if (!seen.has(other)) {
        seen.add(other);
        found.push(other);
        next.push(other);
      }
    }
    frontier = next;
  }
  return { links: [...links.values()], itemIds: found };
}

export interface ItemLink {
  linkId: string;
  linkType: string;
  direction: 'outgoing' | 'incoming';
  /** The item at the other end. */
  itemId: string;
  title: string;
  type: string;
  /** BR4.2: `archived` when the other end is archived. */
  state: 'active' | 'archived';
}

/** BR8.1, BR4.2: an item's live links both ways, archived other ends marked. */
export async function liveLinksOf(trx: OrgTransaction, itemId: string): Promise<ItemLink[]> {
  const { rows } = await sql<ItemLink>`
    SELECT l.link_id AS "linkId", l.link_type AS "linkType",
           CASE WHEN l.from_item_id = ${itemId}::uuid THEN 'outgoing' ELSE 'incoming' END AS direction,
           o.item_id AS "itemId", ov.title, o.type, o.status AS state
      FROM links l
      JOIN items o ON o.item_id = CASE WHEN l.from_item_id = ${itemId}::uuid THEN l.to_item_id ELSE l.from_item_id END
      JOIN item_versions ov ON ov.version_id = o.current_version_id
     WHERE l.removed_in_version_id IS NULL
       AND l.organisation_id = ${currentOrganisation()}
       AND (l.from_item_id = ${itemId}::uuid OR l.to_item_id = ${itemId}::uuid)
     ORDER BY ov.title, l.link_id
  `.execute(trx);
  return rows;
}

/** BR8.4: the links live at `at` (added at or before, not yet removed). */
export async function linksLiveAt(trx: OrgTransaction, at: Date): Promise<LinkRow[]> {
  return trx
    .selectFrom('links as l')
    .select(linkColumns)
    .where('l.added_at', '<=', at)
    .where((eb) => eb.or([eb('l.removed_at', 'is', null), eb('l.removed_at', '>', at)]))
    .orderBy('l.link_id')
    .execute();
}

/** BR3.2: the live link of a type between two items, if any. */
export async function findLiveLink(
  trx: OrgTransaction,
  fromItemId: string,
  toItemId: string,
  linkType: string,
) {
  return trx
    .selectFrom('links as l')
    .select(linkColumns)
    .where('l.from_item_id', '=', fromItemId)
    .where('l.to_item_id', '=', toItemId)
    .where('l.link_type', '=', linkType)
    .where('l.removed_in_version_id', 'is', null)
    .executeTakeFirst();
}

/** BR3.4: the item's live "in context" link, if any. */
export async function liveContextLink(trx: OrgTransaction, itemId: string) {
  return trx
    .selectFrom('links as l')
    .select(linkColumns)
    .where('l.from_item_id', '=', itemId)
    .where('l.link_type', '=', 'in-context')
    .where('l.removed_in_version_id', 'is', null)
    .executeTakeFirst();
}

export async function insertLink(
  trx: OrgTransaction,
  link: { fromItemId: string; toItemId: string; linkType: string; versionId: string; at: Date },
) {
  await trx
    .insertInto('links')
    .values({
      organisation_id: currentOrganisation(),
      from_item_id: link.fromItemId,
      to_item_id: link.toItemId,
      link_type: link.linkType,
      added_in_version_id: link.versionId,
      added_at: link.at,
    })
    .execute();
}

/** BR3.3: ends a live link, recording the version that removed it and when. */
export async function removeLink(trx: OrgTransaction, linkId: string, versionId: string, at: Date) {
  await trx
    .updateTable('links')
    .set({ removed_in_version_id: versionId, removed_at: at })
    .where('link_id', '=', linkId)
    .execute();
}

/** BR2.3, BR3.3: links a version added or removed, either end, for the before/after view. */
export async function linksChangedIn(trx: OrgTransaction, versionId: string) {
  const { rows } = await sql<LinkRow & { change: 'added' | 'removed'; otherTitle: string }>`
    SELECT l.link_id AS "linkId", l.from_item_id AS "fromItemId", l.to_item_id AS "toItemId",
           l.link_type AS "linkType",
           CASE WHEN l.added_in_version_id = ${versionId}::uuid THEN 'added' ELSE 'removed' END AS change,
           ov.title AS "otherTitle"
      FROM links l
      JOIN item_versions me ON me.version_id = ${versionId}::uuid
      JOIN items o ON o.item_id = CASE WHEN l.from_item_id = me.item_id THEN l.to_item_id ELSE l.from_item_id END
      JOIN item_versions ov ON ov.version_id = o.current_version_id
     WHERE l.organisation_id = ${currentOrganisation()}
       AND (l.added_in_version_id = ${versionId}::uuid OR l.removed_in_version_id = ${versionId}::uuid)
     ORDER BY l.link_id
  `.execute(trx);
  return rows;
}
