/**
 * Items and their append-only versions (entities Item, ItemVersion; BR2.1, BR8.4). Reads take the
 * current version through `items.current_version_id`; point-in-time reads pick each item's
 * latest version approved at or before the time (index `item_versions_approved_idx`).
 */
import { sql } from 'kysely';
import type { AppliesTo, ApprovalRule, OwnerRef, Source } from '@ce/db/schema';
import type { OrgTransaction } from '../../db/with-organisation.ts';
import { currentOrganisation } from '../../repo/current-organisation.ts';

export interface VersionRecord {
  versionId: string;
  itemId: string;
  versionNumber: number;
  typeVersion: number;
  title: string;
  content: string;
  why: string | null;
  typeFields: Record<string, unknown>;
  owners: OwnerRef[];
  appliesTo: AppliesTo | null;
  reviewPeriodDays: number;
  status: 'active' | 'archived';
  approvalRule: ApprovalRule | null;
  validUntil: string | null;
  stillRelevantWhile: string | null;
  sources: Source[];
  proposalId: string;
  proposedBy: string;
  reason: string;
  approvedBy: string;
  approvedAt: Date;
  flags: string[];
}

export const versionColumns = [
  'v.version_id as versionId',
  'v.item_id as itemId',
  'v.version_number as versionNumber',
  'v.type_version as typeVersion',
  'v.title',
  'v.content',
  'v.why',
  'v.type_fields as typeFields',
  'v.owners',
  'v.applies_to as appliesTo',
  'v.review_period_days as reviewPeriodDays',
  'v.status',
  'v.approval_rule as approvalRule',
  sql<string | null>`to_char(v.valid_until, 'YYYY-MM-DD')`.as('validUntil'),
  'v.still_relevant_while as stillRelevantWhile',
  'v.sources',
  'v.proposal_id as proposalId',
  'v.proposed_by as proposedBy',
  'v.reason',
  'v.approved_by as approvedBy',
  'v.approved_at as approvedAt',
  'v.flags',
] as const;

export interface ItemRecord {
  itemId: string;
  type: string;
  status: 'active' | 'archived';
  currentVersionId: string;
  lastReviewedAt: Date | null;
  lastReviewedBy: string | null;
}

const itemColumns = [
  'i.item_id as itemId',
  'i.type',
  'i.status',
  'i.current_version_id as currentVersionId',
  'i.last_reviewed_at as lastReviewedAt',
  'i.last_reviewed_by as lastReviewedBy',
] as const;

/** Locks the item row: every change and ownership change of one item queues here (BR5.0). */
export async function lockItem(
  trx: OrgTransaction,
  itemId: string,
): Promise<ItemRecord | undefined> {
  return trx
    .selectFrom('items as i')
    .select(itemColumns)
    .where('i.item_id', '=', itemId)
    .forUpdate()
    .executeTakeFirst();
}

export async function getItems(trx: OrgTransaction, itemIds: string[]): Promise<ItemRecord[]> {
  if (itemIds.length === 0) return [];
  return trx
    .selectFrom('items as i')
    .select(itemColumns)
    .where('i.item_id', 'in', itemIds)
    .execute();
}

/** Items with their current version (C7 `getItems` without a time). */
export async function currentItems(trx: OrgTransaction, itemIds: string[]) {
  if (itemIds.length === 0) return [];
  return trx
    .selectFrom('items as i')
    .innerJoin('item_versions as v', 'v.version_id', 'i.current_version_id')
    .select([...itemColumns, ...versionColumns])
    .where('i.item_id', 'in', itemIds)
    .execute();
}

export async function getVersion(
  trx: OrgTransaction,
  versionId: string,
): Promise<VersionRecord | undefined> {
  return trx
    .selectFrom('item_versions as v')
    .select(versionColumns)
    .where('v.version_id', '=', versionId)
    .executeTakeFirst();
}

/** BR2.3: every version of an item, newest first. */
export async function listVersions(trx: OrgTransaction, itemId: string): Promise<VersionRecord[]> {
  return trx
    .selectFrom('item_versions as v')
    .select(versionColumns)
    .where('v.item_id', '=', itemId)
    .orderBy('v.version_number', 'desc')
    .execute();
}

export async function nextVersionNumber(trx: OrgTransaction, itemId: string): Promise<number> {
  const row = await trx
    .selectFrom('item_versions')
    .select((eb) => eb.fn.max('version_number').as('n'))
    .where('item_id', '=', itemId)
    .executeTakeFirst();
  return Number(row?.n ?? 0) + 1;
}

/** BR8.4: each item's version current at `at` (latest approved at or before it). */
export async function versionsAt(
  trx: OrgTransaction,
  itemIds: string[],
  at: Date,
): Promise<Map<string, VersionRecord>> {
  if (itemIds.length === 0) return new Map();
  const rows = await trx
    .selectFrom('item_versions as v')
    .distinctOn('v.item_id')
    .select(versionColumns)
    .where('v.item_id', 'in', itemIds)
    .where('v.approved_at', '<=', at)
    .orderBy('v.item_id')
    .orderBy('v.approved_at', 'desc')
    .orderBy('v.version_number', 'desc')
    .execute();
  return new Map(rows.map((r) => [r.itemId, r]));
}

/** C7 `currentVersions`. */
export async function currentVersionIds(
  trx: OrgTransaction,
  itemIds: string[],
): Promise<Map<string, string>> {
  if (itemIds.length === 0) return new Map();
  const rows = await trx
    .selectFrom('items')
    .select(['item_id', 'current_version_id'])
    .where('item_id', 'in', itemIds)
    .execute();
  return new Map(rows.map((r) => [r.item_id, r.current_version_id]));
}

export type NewVersion = Omit<VersionRecord, 'flags'> & { flags: string[] };

export async function insertItem(
  trx: OrgTransaction,
  item: { itemId: string; type: string; versionId: string; reviewedAt: Date; reviewedBy: string },
) {
  await trx
    .insertInto('items')
    .values({
      item_id: item.itemId,
      organisation_id: currentOrganisation(),
      type: item.type,
      current_version_id: item.versionId,
      last_reviewed_at: item.reviewedAt,
      last_reviewed_by: item.reviewedBy,
    })
    .execute();
}

export async function insertVersion(trx: OrgTransaction, v: NewVersion) {
  await trx
    .insertInto('item_versions')
    .values({
      version_id: v.versionId,
      organisation_id: currentOrganisation(),
      item_id: v.itemId,
      version_number: v.versionNumber,
      type_version: v.typeVersion,
      title: v.title,
      content: v.content,
      why: v.why,
      type_fields: JSON.stringify(v.typeFields),
      owners: JSON.stringify(v.owners),
      applies_to: v.appliesTo ? JSON.stringify(v.appliesTo) : null,
      review_period_days: v.reviewPeriodDays,
      status: v.status,
      approval_rule: v.approvalRule,
      valid_until: v.validUntil,
      still_relevant_while: v.stillRelevantWhile,
      sources: JSON.stringify(v.sources),
      proposal_id: v.proposalId,
      proposed_by: v.proposedBy,
      reason: v.reason,
      approved_by: v.approvedBy,
      approved_at: v.approvedAt,
      flags: v.flags,
    })
    .execute();
}

/** BR2.1, BR4.1, BR7.2: the item moves to its new version, status and review date. */
export async function setCurrent(
  trx: OrgTransaction,
  itemId: string,
  c: { versionId: string; status: 'active' | 'archived'; reviewedAt: Date; reviewedBy: string },
) {
  await trx
    .updateTable('items')
    .set({
      current_version_id: c.versionId,
      status: c.status,
      last_reviewed_at: c.reviewedAt,
      last_reviewed_by: c.reviewedBy,
    })
    .where('item_id', '=', itemId)
    .execute();
}

/** BR2.5: a confirmation resets the review date without a new version. */
export async function setReviewed(
  trx: OrgTransaction,
  itemId: string,
  reviewedAt: Date,
  reviewedBy: string,
) {
  await trx
    .updateTable('items')
    .set({ last_reviewed_at: reviewedAt, last_reviewed_by: reviewedBy })
    .where('item_id', '=', itemId)
    .execute();
}

/** The organisation's default review period (BR7.1; U2 settings). */
export async function defaultReviewPeriodDays(trx: OrgTransaction): Promise<number> {
  const row = await trx
    .selectFrom('organisation_settings')
    .select('default_review_period_days')
    .executeTakeFirst();
  return row?.default_review_period_days ?? 90;
}
