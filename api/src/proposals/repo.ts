/**
 * U6's tables (entities.md): parties, approvals, change requests, supports, re-assess links,
 * drafts, gap requests and the support settings. Kysely with parameters only; every function runs
 * inside `withOrganisation`, so row-level security limits it to the request's organisation.
 */
import { sql } from 'kysely';
import type { OrgTransaction } from '../db/with-organisation.ts';
import type { OwnerKind, ProposalChanges } from '@ce/db/schema';
import { currentOrganisation } from '../repo/current-organisation.ts';

// ---------- parties (BR2.2) ----------

export interface NewParty {
  itemId: string;
  ownerKind: OwnerKind;
  ownerRef: string | null;
}
export interface PartyRow extends NewParty {
  partyId: string;
  revision: number;
  satisfiedByApprovalId: string | null;
}

export async function insertParties(
  trx: OrgTransaction,
  proposalId: string,
  revision: number,
  parties: NewParty[],
) {
  if (parties.length === 0) return;
  await trx
    .insertInto('approval_parties')
    .values(
      parties.map((p) => ({
        organisation_id: currentOrganisation(),
        proposal_id: proposalId,
        revision,
        item_id: p.itemId,
        owner_kind: p.ownerKind,
        owner_ref: p.ownerRef,
      })),
    )
    .onConflict((oc) => oc.doNothing())
    .execute();
}

export async function deleteParties(trx: OrgTransaction, proposalId: string, revision: number) {
  await trx
    .deleteFrom('approval_parties')
    .where('proposal_id', '=', proposalId)
    .where('revision', '=', revision)
    .execute();
}

export async function listParties(
  trx: OrgTransaction,
  proposalId: string,
  revision: number,
): Promise<PartyRow[]> {
  const rows = await trx
    .selectFrom('approval_parties')
    .select([
      'party_id',
      'revision',
      'item_id',
      'owner_kind',
      'owner_ref',
      'satisfied_by_approval_id',
    ])
    .where('proposal_id', '=', proposalId)
    .where('revision', '=', revision)
    .orderBy('item_id')
    .orderBy('owner_kind')
    .orderBy('owner_ref')
    .execute();
  return rows.map((r) => ({
    partyId: r.party_id,
    revision: r.revision,
    itemId: r.item_id,
    ownerKind: r.owner_kind,
    ownerRef: r.owner_ref,
    satisfiedByApprovalId: r.satisfied_by_approval_id,
  }));
}

export async function satisfyParties(trx: OrgTransaction, partyIds: string[], approvalId: string) {
  if (partyIds.length === 0) return;
  await trx
    .updateTable('approval_parties')
    .set({ satisfied_by_approval_id: approvalId })
    .where('party_id', 'in', partyIds)
    .execute();
}

// ---------- approvals and change requests ----------

export interface NewApproval {
  proposalId: string;
  revision: number;
  approverId: string;
  onBehalfOf?: string[];
  isSelfApproval: boolean;
  isOverride: boolean;
  overrideReason?: string;
  comment?: string | null;
  satisfied: { itemId: string; ownerKind: string; ownerRef: string | null }[];
}
export interface ApprovalRow {
  approvalId: string;
  revision: number;
  approverId: string;
  onBehalfOf: string[] | null;
  isSelfApproval: boolean;
  isOverride: boolean;
  overrideReason: string | null;
  comment: string | null;
  approvedAt: Date;
}

export async function insertApproval(trx: OrgTransaction, a: NewApproval) {
  const row = await trx
    .insertInto('approvals')
    .values({
      organisation_id: currentOrganisation(),
      proposal_id: a.proposalId,
      revision: a.revision,
      approver_id: a.approverId,
      on_behalf_of: a.onBehalfOf ? JSON.stringify(a.onBehalfOf) : null,
      is_self_approval: a.isSelfApproval,
      is_override: a.isOverride,
      override_reason: a.overrideReason ?? null,
      comment: a.comment ?? null,
      satisfied: JSON.stringify(a.satisfied),
    })
    .returning('approval_id')
    .executeTakeFirstOrThrow();
  return row.approval_id;
}

export async function listApprovals(
  trx: OrgTransaction,
  proposalId: string,
  revision?: number,
): Promise<ApprovalRow[]> {
  let query = trx
    .selectFrom('approvals')
    .select([
      'approval_id',
      'revision',
      'approver_id',
      'on_behalf_of',
      'is_self_approval',
      'is_override',
      'override_reason',
      'comment',
      'approved_at',
    ])
    .where('proposal_id', '=', proposalId)
    .orderBy('approved_at')
    .orderBy('approval_id');
  if (revision !== undefined) query = query.where('revision', '=', revision);
  return (await query.execute()).map((r) => ({
    approvalId: r.approval_id,
    revision: r.revision,
    approverId: r.approver_id,
    onBehalfOf: r.on_behalf_of as string[] | null,
    isSelfApproval: r.is_self_approval,
    isOverride: r.is_override,
    overrideReason: r.override_reason,
    comment: r.comment,
    approvedAt: r.approved_at,
  }));
}

export async function insertChangeRequest(
  trx: OrgTransaction,
  c: { proposalId: string; revision: number; requestedBy: string; reason: string },
) {
  const row = await trx
    .insertInto('change_requests')
    .values({
      organisation_id: currentOrganisation(),
      proposal_id: c.proposalId,
      revision: c.revision,
      requested_by: c.requestedBy,
      reason: c.reason,
    })
    .returning('change_request_id')
    .executeTakeFirstOrThrow();
  return row.change_request_id;
}

export async function listChangeRequests(trx: OrgTransaction, proposalId: string) {
  const rows = await trx
    .selectFrom('change_requests')
    .select(['change_request_id', 'revision', 'requested_by', 'reason', 'requested_at'])
    .where('proposal_id', '=', proposalId)
    .orderBy('requested_at')
    .execute();
  return rows.map((r) => ({
    changeRequestId: r.change_request_id,
    revision: r.revision,
    requestedBy: r.requested_by,
    reason: r.reason,
    requestedAt: r.requested_at,
  }));
}

// ---------- supports (BR8.1) ----------

export type SupportRole = 'reader' | 'contributor' | 'approver' | 'admin';

/** False when this person already supports the proposal (one support each). */
export async function insertSupport(
  trx: OrgTransaction,
  s: {
    proposalId: string;
    userId: string;
    role: SupportRole;
    teamId: string | null;
    comment: string | null;
  },
) {
  const row = await trx
    .insertInto('supports')
    .values({
      organisation_id: currentOrganisation(),
      proposal_id: s.proposalId,
      user_id: s.userId,
      role_at_support: s.role,
      team_id: s.teamId,
      comment: s.comment,
    })
    .onConflict((oc) => oc.columns(['proposal_id', 'user_id']).doNothing())
    .returning('support_id')
    .executeTakeFirst();
  return row !== undefined;
}

export async function listSupports(trx: OrgTransaction, proposalId: string) {
  const rows = await trx
    .selectFrom('supports')
    .select(['user_id', 'role_at_support', 'team_id', 'comment', 'supported_at'])
    .where('proposal_id', '=', proposalId)
    .orderBy('supported_at')
    .execute();
  return rows.map((r) => ({
    userId: r.user_id,
    role: r.role_at_support,
    teamId: r.team_id,
    comment: r.comment,
    supportedAt: r.supported_at,
  }));
}

/** The first group a person belongs to, by name: the "team" a support is counted under. */
export async function teamOf(trx: OrgTransaction, userId: string): Promise<string | null> {
  const row = await trx
    .selectFrom('group_members as m')
    .innerJoin('groups as g', 'g.group_id', 'm.group_id')
    .select('g.group_id')
    .where('m.user_id', '=', userId)
    .orderBy('g.name')
    .executeTakeFirst();
  return row?.group_id ?? null;
}

// ---------- re-assess links (BR8.5) ----------

/** False when the original proposal already has one (the unique key is the backstop). */
export async function insertReassessLink(
  trx: OrgTransaction,
  l: { originalProposalId: string; contextItemId: string; reassessProposalId: string },
) {
  const row = await trx
    .insertInto('reassessment_links')
    .values({
      organisation_id: currentOrganisation(),
      original_proposal_id: l.originalProposalId,
      context_item_id: l.contextItemId,
      reassess_proposal_id: l.reassessProposalId,
    })
    .onConflict((oc) => oc.column('original_proposal_id').doNothing())
    .returning('reassessment_id')
    .executeTakeFirst();
  return row !== undefined;
}

export async function findReassessLink(trx: OrgTransaction, originalProposalId: string) {
  const row = await trx
    .selectFrom('reassessment_links')
    .select(['reassess_proposal_id', 'context_item_id'])
    .where('original_proposal_id', '=', originalProposalId)
    .executeTakeFirst();
  return (
    row && { reassessProposalId: row.reassess_proposal_id, contextItemId: row.context_item_id }
  );
}

// ---------- drafts (BR1.7) ----------

export interface DraftRow {
  draftId: string;
  kind: 'create' | 'change' | 'add-link' | 'remove-link';
  itemId: string | null;
  changes: ProposalChanges;
  reason: string | null;
  /** U19 (CC13): the proposal this draft revises, or null. */
  proposalId: string | null;
  createdAt: Date;
  updatedAt: Date;
}
export interface DraftFields {
  kind: DraftRow['kind'];
  itemId?: string | null;
  changes: ProposalChanges;
  reason?: string | null;
  proposalId?: string | null;
}

const draftColumns = [
  'draft_id',
  'kind',
  'item_id',
  'changes',
  'reason',
  'proposal_id',
  'created_at',
  'updated_at',
] as const;
const toDraft = (r: {
  draft_id: string;
  kind: DraftRow['kind'];
  item_id: string | null;
  changes: ProposalChanges;
  reason: string | null;
  proposal_id: string | null;
  created_at: Date;
  updated_at: Date;
}): DraftRow => ({
  draftId: r.draft_id,
  kind: r.kind,
  itemId: r.item_id,
  changes: r.changes,
  reason: r.reason,
  proposalId: r.proposal_id,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

export async function insertDraft(trx: OrgTransaction, userId: string, d: DraftFields) {
  return toDraft(
    await trx
      .insertInto('drafts')
      .values({
        organisation_id: currentOrganisation(),
        user_id: userId,
        kind: d.kind,
        item_id: d.itemId ?? null,
        changes: JSON.stringify(d.changes),
        reason: d.reason ?? null,
        proposal_id: d.proposalId ?? null,
        updated_at: new Date(),
      })
      .returning(draftColumns)
      .executeTakeFirstOrThrow(),
  );
}

/** Only the creator's own draft is ever found (BR1.7). */
export async function getDraft(trx: OrgTransaction, userId: string, draftId: string) {
  const row = await trx
    .selectFrom('drafts')
    .select(draftColumns)
    .where('draft_id', '=', draftId)
    .where('user_id', '=', userId)
    .executeTakeFirst();
  return row && toDraft(row);
}

export async function listDrafts(trx: OrgTransaction, userId: string) {
  const rows = await trx
    .selectFrom('drafts')
    .select(draftColumns)
    .where('user_id', '=', userId)
    .orderBy('updated_at', 'desc')
    .orderBy('draft_id')
    .execute();
  return rows.map(toDraft);
}

export async function updateDraft(
  trx: OrgTransaction,
  userId: string,
  draftId: string,
  d: DraftFields,
) {
  const row = await trx
    .updateTable('drafts')
    .set({
      kind: d.kind,
      item_id: d.itemId ?? null,
      changes: JSON.stringify(d.changes),
      reason: d.reason ?? null,
      proposal_id: d.proposalId ?? null,
      updated_at: new Date(),
    })
    .where('draft_id', '=', draftId)
    .where('user_id', '=', userId)
    .returning(draftColumns)
    .executeTakeFirst();
  return row && toDraft(row);
}

export async function deleteDraft(trx: OrgTransaction, userId: string, draftId: string) {
  const row = await trx
    .deleteFrom('drafts')
    .where('draft_id', '=', draftId)
    .where('user_id', '=', userId)
    .returning('draft_id')
    .executeTakeFirst();
  return row !== undefined;
}

// ---------- gap requests (BR7) ----------

export interface GapRow {
  gapRequestId: string;
  raisedBy: string;
  question: string;
  nearestContextId: string | null;
  status: 'open' | 'accepted' | 'dismissed';
  draftId: string | null;
  resolutionReason: string | null;
  createdAt: Date;
}
const gapColumns = [
  'gap_request_id',
  'raised_by',
  'question',
  'nearest_context_id',
  'status',
  'draft_id',
  'resolution_reason',
  'created_at',
] as const;
const toGap = (r: {
  gap_request_id: string;
  raised_by: string;
  question: string;
  nearest_context_id: string | null;
  status: GapRow['status'];
  draft_id: string | null;
  resolution_reason: string | null;
  created_at: Date;
}): GapRow => ({
  gapRequestId: r.gap_request_id,
  raisedBy: r.raised_by,
  question: r.question,
  nearestContextId: r.nearest_context_id,
  status: r.status,
  draftId: r.draft_id,
  resolutionReason: r.resolution_reason,
  createdAt: r.created_at,
});

export async function findGapByKey(trx: OrgTransaction, raisedBy: string, key: string) {
  const row = await trx
    .selectFrom('gap_requests')
    .select(gapColumns)
    .where('raised_by', '=', raisedBy)
    .where('idempotency_key', '=', key)
    .executeTakeFirst();
  return row && toGap(row);
}

export async function insertGap(
  trx: OrgTransaction,
  g: {
    raisedBy: string;
    question: string;
    nearestContextId: string | null;
    idempotencyKey: string;
  },
) {
  const row = await trx
    .insertInto('gap_requests')
    .values({
      organisation_id: currentOrganisation(),
      raised_by: g.raisedBy,
      question: g.question,
      nearest_context_id: g.nearestContextId,
      idempotency_key: g.idempotencyKey,
    })
    .onConflict((oc) => oc.columns(['organisation_id', 'raised_by', 'idempotency_key']).doNothing())
    .returning(gapColumns)
    .executeTakeFirst();
  return row && toGap(row);
}

export async function getGap(trx: OrgTransaction, gapRequestId: string, lock = false) {
  let query = trx
    .selectFrom('gap_requests')
    .select(gapColumns)
    .where('gap_request_id', '=', gapRequestId);
  if (lock) query = query.forUpdate();
  const row = await query.executeTakeFirst();
  return row && toGap(row);
}

export async function listGaps(
  trx: OrgTransaction,
  status: GapRow['status'] | undefined,
  limit: number,
) {
  let query = trx
    .selectFrom('gap_requests')
    .select(gapColumns)
    .orderBy('created_at')
    .orderBy('gap_request_id')
    .limit(limit);
  if (status) query = query.where('status', '=', status);
  return (await query.execute()).map(toGap);
}

export async function resolveGap(
  trx: OrgTransaction,
  gapRequestId: string,
  r: { status: 'accepted' | 'dismissed'; by: string; reason?: string; draftId?: string },
) {
  await trx
    .updateTable('gap_requests')
    .set({
      status: r.status,
      resolution_reason: r.reason ?? null,
      resolved_by: r.by,
      resolved_at: new Date(),
      draft_id: r.draftId ?? null,
    })
    .where('gap_request_id', '=', gapRequestId)
    .execute();
}

// ---------- settings (BR8.4) ----------

export interface SupportSettings {
  supporterCount: number;
  activePeoplePercent: number;
}
export const DEFAULT_SUPPORT_SETTINGS: SupportSettings = {
  supporterCount: 5,
  activePeoplePercent: 10,
};

export async function getSupportSettings(trx: OrgTransaction): Promise<SupportSettings> {
  const row = await trx
    .selectFrom('support_settings')
    .select(['supporter_count', 'active_people_percent'])
    .executeTakeFirst();
  return row
    ? { supporterCount: row.supporter_count, activePeoplePercent: row.active_people_percent }
    : DEFAULT_SUPPORT_SETTINGS;
}

export async function saveSupportSettings(trx: OrgTransaction, s: SupportSettings, by: string) {
  await trx
    .insertInto('support_settings')
    .values({
      organisation_id: currentOrganisation(),
      supporter_count: s.supporterCount,
      active_people_percent: s.activePeoplePercent,
      updated_by: by,
      updated_at: new Date(),
    })
    .onConflict((oc) =>
      oc.column('organisation_id').doUpdateSet({
        supporter_count: s.supporterCount,
        active_people_percent: s.activePeoplePercent,
        updated_by: by,
        updated_at: new Date(),
      }),
    )
    .execute();
}

/** BR8.4: active people (service accounts are not in `user`). */
export async function countActivePeople(trx: OrgTransaction) {
  const row = await trx
    .selectFrom('user')
    .select(sql<number>`count(*)::int`.as('n'))
    .where('organisation_id', '=', currentOrganisation())
    .where('status', '=', 'active')
    .executeTakeFirstOrThrow();
  return row.n;
}
