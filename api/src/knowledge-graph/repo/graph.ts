/**
 * The map, paged (NFR Design performance Q1, NFR3.1; BR8.4): items in the order they were first
 * approved (then by id), each as its version stood at `asOf`, archived ones left out, with the
 * links live at `asOf` between the page and the pages before it. The caller fixes `asOf` on the
 * first page and carries it in the cursor, so every page reads the same moment.
 */
import { sql } from 'kysely';
import type { OrgTransaction } from '../../db/with-organisation.ts';
import { currentOrganisation } from '../../repo/current-organisation.ts';
import type { LinkRow } from './links.ts';

export const GRAPH_PAGE_MAX = 2000;

export interface GraphNode {
  itemId: string;
  title: string;
  type: string;
  status: 'active';
  ownerIds: string[];
  contextId: string | null;
  firstApprovedAt: Date;
}

export interface GraphKey {
  /** The first approval time as PostgreSQL text, so no precision is lost. */
  at: string;
  id: string;
}

export async function graphPage(
  trx: OrgTransaction,
  o: { asOf: Date; limit: number; after?: GraphKey },
): Promise<{ items: GraphNode[]; links: LinkRow[]; next: GraphKey | null }> {
  const limit = Math.min(Math.max(o.limit, 1), GRAPH_PAGE_MAX);
  const org = currentOrganisation();
  const { rows } = await sql<
    Omit<GraphNode, 'contextId'> & { at: string; owners: { ref_id: string }[] }
  >`
    SELECT f.item_id AS "itemId", f.approved_at AS "firstApprovedAt", f.approved_at::text AS at,
           cur.title, i.type, cur.status, cur.owners
      FROM item_versions f
      JOIN items i ON i.item_id = f.item_id
      CROSS JOIN LATERAL (
        SELECT v.title, v.status, v.owners FROM item_versions v
         WHERE v.organisation_id = ${org} AND v.item_id = f.item_id AND v.approved_at <= ${o.asOf}
         ORDER BY v.approved_at DESC, v.version_number DESC LIMIT 1) cur
     WHERE f.organisation_id = ${org} AND f.version_number = 1 AND f.approved_at <= ${o.asOf}
       AND cur.status = 'active'
       AND (${o.after?.at ?? null}::timestamptz IS NULL
            OR (f.approved_at, f.item_id) > (${o.after?.at ?? null}::timestamptz, ${o.after?.id ?? null}::uuid))
     ORDER BY f.approved_at, f.item_id
     LIMIT ${limit + 1}
  `.execute(trx);
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  if (!last) return { items: [], links: [], next: null };

  // Set-based from here (no per-row subqueries): every link live at the moment that touches
  // this page, with each end's first approval, so links to later pages wait for those pages.
  const ids = page.map((r) => r.itemId);
  const { rows: touching } = await sql<LinkRow & { laterEnd: boolean }>`
    SELECT l.link_id AS "linkId", l.from_item_id AS "fromItemId", l.to_item_id AS "toItemId",
           l.link_type AS "linkType",
           ((fa.approved_at, fa.item_id) > (${last.at}::timestamptz, ${last.itemId}::uuid)
            OR (fb.approved_at, fb.item_id) > (${last.at}::timestamptz, ${last.itemId}::uuid)) AS "laterEnd"
      FROM links l
      JOIN item_versions fa ON fa.item_id = l.from_item_id AND fa.version_number = 1
      JOIN item_versions fb ON fb.item_id = l.to_item_id AND fb.version_number = 1
     WHERE l.organisation_id = ${org}
       AND l.added_at <= ${o.asOf} AND (l.removed_at IS NULL OR l.removed_at > ${o.asOf})
       AND (l.from_item_id = ANY(${ids}::uuid[]) OR l.to_item_id = ANY(${ids}::uuid[]))
     ORDER BY l.link_id
  `.execute(trx);

  // Ends on earlier pages may have been archived by the moment: one status read for all of them.
  const onPage = new Set(ids);
  const others = [
    ...new Set(touching.flatMap((l) => [l.fromItemId, l.toItemId]).filter((id) => !onPage.has(id))),
  ];
  const archived = new Set<string>();
  if (others.length > 0) {
    const { rows: statuses } = await sql<{ itemId: string; status: string }>`
      SELECT DISTINCT ON (v.item_id) v.item_id AS "itemId", v.status
        FROM item_versions v
       WHERE v.organisation_id = ${org} AND v.item_id = ANY(${others}::uuid[])
         AND v.approved_at <= ${o.asOf}
       ORDER BY v.item_id, v.approved_at DESC, v.version_number DESC
    `.execute(trx);
    for (const s of statuses) if (s.status !== 'active') archived.add(s.itemId);
  }
  // (An end first approved after the moment sorts after this page, so `laterEnd` drops it.)
  const known = new Set<string>(others.filter((id) => !archived.has(id)));
  const live = (id: string) => onPage.has(id) || known.has(id);
  const contextOf = new Map(
    touching
      .filter((l) => l.linkType === 'in-context' && onPage.has(l.fromItemId))
      .map((l) => [l.fromItemId, l.toItemId]),
  );
  const links = touching
    .filter((l) => !l.laterEnd && live(l.fromItemId) && live(l.toItemId))
    .map(({ linkId, fromItemId, toItemId, linkType }) => ({
      linkId,
      fromItemId,
      toItemId,
      linkType,
    }));

  return {
    items: page.map((r) => ({
      itemId: r.itemId,
      title: r.title,
      type: r.type,
      status: r.status,
      ownerIds: r.owners.map((owner) => owner.ref_id),
      contextId: contextOf.get(r.itemId) ?? null,
      firstApprovedAt: r.firstApprovedAt,
    })),
    links,
    next: rows.length > limit ? { at: last.at, id: last.itemId } : null,
  };
}
