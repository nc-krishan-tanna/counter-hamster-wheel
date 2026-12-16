/**
 * Full-text search (BR8.2; NFR Design performance, NFR2.1): one `item_search` row per unarchived
 * item's current version, a GIN index, `websearch_to_tsquery` and `ts_rank_cd`, 50 per page. The
 * row is rewritten in the transaction that applies a change, and deleted on archive.
 */
import { sql } from 'kysely';
import type { OwnerRef, Source } from '@ce/db/schema';
import type { OrgTransaction } from '../../db/with-organisation.ts';
import { currentOrganisation } from '../../repo/current-organisation.ts';

export const SEARCH_MAX_RESULTS = 50;

export interface SearchHit {
  itemId: string;
  type: string;
  title: string;
  owners: OwnerRef[];
  sources: Source[];
  lastReviewedAt: Date | null;
  rank: number;
  /** U9 BR7.1: places the item was seen in connected sources. */
  placesSeen: number;
}

export async function searchItems(
  trx: OrgTransaction,
  text: string,
  options: { type?: string; limit?: number } = {},
): Promise<SearchHit[]> {
  const limit = Math.min(options.limit ?? SEARCH_MAX_RESULTS, SEARCH_MAX_RESULTS);
  const { rows } = await sql<SearchHit>`
    SELECT i.item_id AS "itemId", i.type, v.title, v.owners, v.sources,
           i.last_reviewed_at AS "lastReviewedAt",
           -- U9 BR7.2: a small boost for items seen in more places, capped at 30%.
           ts_rank_cd(s.document, q)
             * LEAST(1.3, 1 + 0.1 * ln(1 + coalesce(st.places_seen, 0))) AS rank,
           coalesce(st.places_seen, 0) AS "placesSeen"
      FROM item_search s
      CROSS JOIN websearch_to_tsquery('english', ${text}) q
      JOIN items i ON i.item_id = s.item_id
      JOIN item_versions v ON v.version_id = i.current_version_id
      LEFT JOIN item_strength st ON st.item_id = i.item_id
     WHERE s.organisation_id = ${currentOrganisation()}
       AND s.document @@ q
       AND i.status = 'active'
       AND (${options.type ?? null}::text IS NULL OR i.type = ${options.type ?? null})
     ORDER BY rank DESC, i.item_id
     LIMIT ${limit}
  `.execute(trx);
  return rows;
}

/** Rebuilds the item's row from its current version; removes it when the item is archived. */
export async function writeSearchRow(trx: OrgTransaction, itemId: string) {
  await deleteSearchRow(trx, itemId);
  await sql`
    INSERT INTO item_search (organisation_id, item_id, document)
    SELECT i.organisation_id, i.item_id, item_search_document(v.title, v.why, v.content, v.type_fields)
      FROM items i JOIN item_versions v ON v.version_id = i.current_version_id
     WHERE i.item_id = ${itemId}::uuid AND i.status = 'active'
  `.execute(trx);
}

export async function deleteSearchRow(trx: OrgTransaction, itemId: string) {
  await trx.deleteFrom('item_search').where('item_id', '=', itemId).execute();
}
