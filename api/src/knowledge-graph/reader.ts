/**
 * KnowledgeGraphReader (contract C7) and the reads behind U3's routes (W2, W3, W7). Every read
 * runs in the caller's `withOrganisation` transaction, under row-level security (NFR14.1).
 */
import { sql } from 'kysely';
import type { Source } from '@ce/db/schema';
import type { OrgTransaction } from '../db/with-organisation.ts';
import { ProblemError } from '../domain/errors.ts';
import { itemHistory } from './history.ts';
import { observe } from './metrics.ts';
import { temporaryContexts } from './repo/contexts.ts';
import { graphPage, type GraphKey } from './repo/graph.ts';
import { liveLinksOf, neighbours as linkNeighbours } from './repo/links.ts';
import { currentOwners, expandToPeople, groupsOf, itemsOwnedBy } from './repo/owners.ts';
import { searchItems } from './repo/search.ts';
import { activeTypeDefinitions } from './repo/types.ts';
import { currentItems, getItems as itemRecords, getVersion, versionsAt } from './repo/versions.ts';

const DAY_MS = 86_400_000;

/** BR7.2: stale once now is past the last review plus the review period, in UTC days. */
export const freshnessOf = (lastReviewedAt: Date | null, reviewPeriodDays: number, now: Date) =>
  lastReviewedAt && now.getTime() > lastReviewedAt.getTime() + reviewPeriodDays * DAY_MS
    ? ('stale' as const)
    : ('fresh' as const);

/** C7 `getItems`: current versions, or as they stood at `atTime` (BR8.4), or one version. */
async function getItems(
  trx: OrgTransaction,
  itemIds: string[],
  options: { atTime?: Date; atVersion?: string } = {},
) {
  if (options.atVersion) {
    const v = await getVersion(trx, options.atVersion);
    return v && itemIds.includes(v.itemId) ? [{ ...v }] : [];
  }
  if (options.atTime) return [...(await versionsAt(trx, itemIds, options.atTime)).values()];
  return currentItems(trx, itemIds);
}

/** BR8.3: depth 1 or 2 only. */
async function neighbours(
  trx: OrgTransaction,
  itemIds: string[],
  depth: number,
  options: { includeArchived?: boolean } = {},
) {
  if (depth !== 1 && depth !== 2)
    throw new ProblemError('validation-failed', [{ field: 'depth', message: 'Must be 1 or 2.' }]);
  return linkNeighbours(trx, itemIds, depth, options);
}

/** BR8.2: current versions of approved, unarchived items (role limits are U2's pipeline's). */
async function search(
  trx: OrgTransaction,
  text: string,
  options: { type?: string; limit?: number } = {},
) {
  const started = performance.now();
  const hits = await searchItems(trx, text, options);
  observe('kgSearch', started);
  return hits;
}

/** BR7.2: unarchived items whose review period had run out at `asOf`. */
async function staleItems(trx: OrgTransaction, asOf: Date) {
  const { rows } = await sql<{
    itemId: string;
    title: string;
    lastReviewedAt: Date;
    reviewPeriodDays: number;
  }>`
    SELECT i.item_id AS "itemId", v.title, i.last_reviewed_at AS "lastReviewedAt",
           v.review_period_days AS "reviewPeriodDays"
      FROM items i JOIN item_versions v ON v.version_id = i.current_version_id
     WHERE i.status = 'active'
       AND i.last_reviewed_at + v.review_period_days * interval '1 day' < ${asOf}
     ORDER BY i.last_reviewed_at, i.item_id
  `.execute(trx);
  return rows;
}

/** BR8.1: a source the reader may not see shows "restricted", never its excerpt (NFR6.1). */
export function visibleSources(sources: Source[], role: string, policy: string) {
  return sources.map((s) =>
    s.adminOnly && policy === 'keep-raw-admin-only' && role !== 'Admin'
      ? { kind: s.kind, title: s.title, restricted: true as const }
      : s,
  );
}

/** W2 (BR8.1): an item as a reader sees it. Undefined when it is not this organisation's. */
async function readItem(
  trx: OrgTransaction,
  itemId: string,
  options: { role: string; now?: Date },
) {
  const started = performance.now();
  const [item] = await currentItems(trx, [itemId]);
  if (!item) return undefined;
  const owners = (await currentOwners(trx, [itemId])).get(itemId) ?? [];
  const settings = await trx
    .selectFrom('organisation_settings')
    .select('sensitive_content_policy')
    .executeTakeFirst();
  const view = {
    itemId: item.itemId,
    type: item.type,
    status: item.status,
    versionId: item.versionId,
    versionNumber: item.versionNumber,
    title: item.title,
    content: item.content,
    why: item.why,
    typeFields: item.typeFields,
    owners,
    unowned: (await expandToPeople(trx, owners)).length === 0,
    appliesTo: item.appliesTo,
    reviewPeriodDays: item.reviewPeriodDays,
    lastReviewedAt: item.lastReviewedAt,
    lastReviewedBy: item.lastReviewedBy,
    freshness: freshnessOf(item.lastReviewedAt, item.reviewPeriodDays, options.now ?? new Date()),
    approvalRule: item.approvalRule,
    validUntil: item.validUntil,
    stillRelevantWhile: item.stillRelevantWhile,
    sources: visibleSources(
      item.sources,
      options.role,
      settings?.sensitive_content_policy ?? 'keep-raw-admin-only',
    ),
    approvedBy: item.approvedBy,
    approvedAt: item.approvedAt,
    flags: item.flags,
    links: await liveLinksOf(trx, itemId),
  };
  observe('kgItemRead', started);
  return view;
}

async function readGraphPage(
  trx: OrgTransaction,
  o: { asOf: Date; limit: number; after?: GraphKey },
) {
  const started = performance.now();
  const page = await graphPage(trx, o);
  observe('kgGraphPage', started);
  return page;
}

export const KnowledgeGraphReader = {
  getItems,
  neighbours,
  search,
  staleItems,
  typeDefinitions: activeTypeDefinitions,
  temporaryContexts,
  // Reads behind U3's routes and U1's item page.
  readItem,
  items: itemRecords,
  links: liveLinksOf,
  history: itemHistory,
  graphPage: readGraphPage,
  version: getVersion,
  // U7 (C7 additive): ownership reads for reminders, confirmations and the stale-and-due list.
  currentOwners,
  expandToPeople,
  itemsOwnedBy,
  groupsOf,
};
