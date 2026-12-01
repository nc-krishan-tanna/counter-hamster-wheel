/**
 * The "in context" chain (BR6.1 to BR6.3, BR3.4): one recursive query upwards over the live
 * in-context links, under row-level security, so it never reaches another organisation.
 */
import { sql } from 'kysely';
import type { ApprovalRule, OwnerRef } from '@ce/db/schema';
import type { OrgTransaction } from '../../db/with-organisation.ts';
import { currentOrganisation } from '../../repo/current-organisation.ts';

/** BR6.3: a walk longer than this is treated as an error (BR3.4 forbids loops). */
export const MAX_CONTEXT_STEPS = 50;

export interface ContextNode {
  itemId: string;
  title: string;
  status: 'active' | 'archived';
  approvalRule: ApprovalRule | null;
  /** The context's version owners (current owners are worked out by the caller, BR5.0). */
  owners: OwnerRef[];
  validUntil: string | null;
  stillRelevantWhile: string | null;
}

export class ContextChainTooLong extends Error {
  constructor() {
    super(`context chain longer than ${MAX_CONTEXT_STEPS} steps`);
  }
}

/**
 * The contexts above `startId`, nearest first; with `includeStart`, `startId` itself first (a
 * create proposal names its context). Archived contexts are returned too: the caller passes
 * through them (BR6.3).
 */
export async function contextChain(
  trx: OrgTransaction,
  startId: string,
  options: { includeStart?: boolean } = {},
): Promise<ContextNode[]> {
  const { rows } = await sql<ContextNode & { depth: number }>`
    WITH RECURSIVE chain (item_id, depth) AS (
      SELECT i.item_id, 0 FROM items i WHERE i.item_id = ${startId}::uuid
      UNION ALL
      SELECT l.to_item_id, c.depth + 1
        FROM chain c
        JOIN links l ON l.organisation_id = ${currentOrganisation()}
                    AND l.from_item_id = c.item_id
                    AND l.link_type = 'in-context'
                    AND l.removed_in_version_id IS NULL
       WHERE c.depth <= ${MAX_CONTEXT_STEPS}
    )
    SELECT c.item_id AS "itemId", c.depth, v.title, i.status, v.approval_rule AS "approvalRule",
           v.owners, to_char(v.valid_until, 'YYYY-MM-DD') AS "validUntil",
           v.still_relevant_while AS "stillRelevantWhile"
      FROM chain c
      JOIN items i ON i.item_id = c.item_id
      JOIN item_versions v ON v.version_id = i.current_version_id
     ORDER BY c.depth
  `.execute(trx);
  if (rows.some((r) => r.depth > MAX_CONTEXT_STEPS)) throw new ContextChainTooLong();
  return rows
    .filter((r) => options.includeStart || r.depth > 0)
    .map((r) => ({
      itemId: r.itemId,
      title: r.title,
      status: r.status,
      approvalRule: r.approvalRule,
      owners: r.owners,
      validUntil: r.validUntil,
      stillRelevantWhile: r.stillRelevantWhile,
    }));
}

/**
 * BR3.4: the organisation's context lock, held to the end of the transaction, so two "in
 * context" changes in one organisation run one after the other and cannot together make a loop.
 */
export async function takeContextLock(trx: OrgTransaction) {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${currentOrganisation()}::text || ':context', 0))`.execute(
    trx,
  );
}

/** BR6.6: contexts whose end date has passed or that carry a condition, as at `asOf`. */
export async function temporaryContexts(trx: OrgTransaction, asOf: Date) {
  const { rows } = await sql<{
    itemId: string;
    title: string;
    validUntil: string | null;
    stillRelevantWhile: string | null;
    pastEndDate: boolean;
  }>`
    SELECT i.item_id AS "itemId", v.title, to_char(v.valid_until, 'YYYY-MM-DD') AS "validUntil",
           v.still_relevant_while AS "stillRelevantWhile",
           coalesce(v.valid_until < (${asOf}::timestamptz AT TIME ZONE 'UTC')::date, false) AS "pastEndDate"
      FROM items i JOIN item_versions v ON v.version_id = i.current_version_id
     WHERE i.type = 'context' AND i.status = 'active'
       AND ((v.valid_until IS NOT NULL AND v.valid_until < (${asOf}::timestamptz AT TIME ZONE 'UTC')::date)
            OR v.still_relevant_while IS NOT NULL)
     ORDER BY v.valid_until NULLS LAST, i.item_id
  `.execute(trx);
  return rows;
}
