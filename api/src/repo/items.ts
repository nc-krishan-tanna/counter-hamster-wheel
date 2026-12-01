/**
 * U1's item reads for the item page (W5) and proposals. Every function runs inside
 * `withOrganisation`, so row-level security limits it to the request's organisation. Since U3 the
 * knowledge graph owns writes (KnowledgeGraphWriter) and these reads delegate to its reader where
 * it has one; archived items are left out of lists (U3 BR4.1).
 */
import type { OwnerRef, Source } from '@ce/db/schema';
import type { OrgTransaction } from '../db/with-organisation.ts';
import { KnowledgeGraphReader } from '../knowledge-graph/index.ts';

export interface VersionView {
  versionId: string;
  itemId: string;
  versionNumber: number;
  title: string;
  content: string;
  why: string | null;
  owners: OwnerRef[];
  sources: Source[];
  proposalId: string;
  approvedBy: string;
  approvedAt: Date;
  flags: string[];
}

export interface LinkView {
  linkId: string;
  /** The item at the other end of the link. */
  itemId: string;
  title: string;
  linkType: string;
}

export interface ItemView {
  itemId: string;
  type: string;
  status: string;
  lastReviewedAt: Date | null;
  version: VersionView;
  linksOut: LinkView[];
  linksIn: LinkView[];
}

const versionColumns = [
  'v.version_id',
  'v.item_id',
  'v.version_number',
  'v.title',
  'v.content',
  'v.why',
  'v.owners',
  'v.sources',
  'v.proposal_id',
  'v.approved_by',
  'v.approved_at',
  'v.flags',
] as const;

interface VersionRow {
  version_id: string;
  item_id: string;
  version_number: number;
  title: string;
  content: string;
  why: string | null;
  owners: OwnerRef[];
  sources: Source[];
  proposal_id: string;
  approved_by: string;
  approved_at: Date;
  flags: string[];
}

export const toVersionView = (r: VersionRow): VersionView => ({
  versionId: r.version_id,
  itemId: r.item_id,
  versionNumber: r.version_number,
  title: r.title,
  content: r.content,
  why: r.why,
  owners: r.owners,
  sources: r.sources,
  proposalId: r.proposal_id,
  approvedBy: r.approved_by,
  approvedAt: r.approved_at,
  flags: r.flags,
});

export async function getItemView(
  trx: OrgTransaction,
  itemId: string,
): Promise<ItemView | undefined> {
  const row = await trx
    .selectFrom('items as i')
    .innerJoin('item_versions as v', 'v.version_id', 'i.current_version_id')
    .select(['i.type', 'i.status', 'i.last_reviewed_at', ...versionColumns])
    .where('i.item_id', '=', itemId)
    .executeTakeFirst();
  if (!row) return undefined;
  const links = await KnowledgeGraphReader.links(trx, itemId);
  const view = (direction: 'outgoing' | 'incoming') =>
    links
      .filter((l) => l.direction === direction)
      .map(({ linkId, itemId: other, title, linkType }) => ({
        linkId,
        itemId: other,
        title,
        linkType,
      }));
  return {
    itemId: row.item_id,
    type: row.type,
    status: row.status,
    lastReviewedAt: row.last_reviewed_at,
    version: toVersionView(row),
    linksOut: view('outgoing'),
    linksIn: view('incoming'),
  };
}

export interface HistoryEntry {
  versionId: string;
  versionNumber: number;
  title: string;
  proposalId: string;
  reason: string;
  origin: string;
  proposerKind: string;
  proposerId: string;
  deciderId: string;
  comment: string | null;
  approvedAt: Date;
  selfApproved: boolean;
}

/** Every version of the item, newest first, with who proposed and decided it and why. */
export async function listHistory(trx: OrgTransaction, itemId: string): Promise<HistoryEntry[]> {
  const rows = await trx
    .selectFrom('item_versions as v')
    .innerJoin('proposals as p', 'p.proposal_id', 'v.proposal_id')
    .innerJoin('decisions as d', 'd.proposal_id', 'v.proposal_id')
    .select([
      'v.version_id',
      'v.version_number',
      'v.title',
      'v.proposal_id',
      'v.approved_at',
      'v.flags',
      'p.reason',
      'p.origin',
      'p.proposer_kind',
      'p.proposer_id',
      'd.decider_id',
      'd.comment',
    ])
    .where('v.item_id', '=', itemId)
    .orderBy('v.version_number', 'desc')
    .execute();
  return rows.map((r) => ({
    versionId: r.version_id,
    versionNumber: r.version_number,
    title: r.title,
    proposalId: r.proposal_id,
    reason: r.reason,
    origin: r.origin,
    proposerKind: r.proposer_kind,
    proposerId: r.proposer_id,
    deciderId: r.decider_id,
    comment: r.comment,
    approvedAt: r.approved_at,
    selfApproved: r.flags.includes('self-approved'),
  }));
}

export interface ItemSummary {
  itemId: string;
  type: string;
  title: string;
  lastReviewedAt: Date | null;
}

/** Approved, unarchived items (U3 BR4.1), ordered by id, cursor-paged (C1 pagination). */
export async function listItems(
  trx: OrgTransaction,
  options: { limit: number; after?: string; type?: string },
): Promise<ItemSummary[]> {
  let query = trx
    .selectFrom('items as i')
    .innerJoin('item_versions as v', 'v.version_id', 'i.current_version_id')
    .select(['i.item_id as itemId', 'i.type', 'v.title', 'i.last_reviewed_at as lastReviewedAt'])
    .where('i.status', '=', 'active')
    .orderBy('i.item_id')
    .limit(options.limit);
  if (options.after) query = query.where('i.item_id', '>', options.after);
  if (options.type) query = query.where('i.type', '=', options.type);
  return query.execute();
}

/** Locks the item row: every decision on one item queues here (reliability design). */
export async function lockItem(trx: OrgTransaction, itemId: string) {
  const row = await trx
    .selectFrom('items')
    .select(['item_id', 'type', 'current_version_id'])
    .where('item_id', '=', itemId)
    .forUpdate()
    .executeTakeFirst();
  return row && { itemId: row.item_id, type: row.type, currentVersionId: row.current_version_id };
}

export async function getVersion(
  trx: OrgTransaction,
  versionId: string,
): Promise<VersionView | undefined> {
  return KnowledgeGraphReader.version(trx, versionId);
}
