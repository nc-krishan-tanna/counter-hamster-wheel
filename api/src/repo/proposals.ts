/**
 * Proposals (ProposalWorkflow). Idempotent insert per C1 and the reliability design: the key is
 * unique per (organisation, proposer); the same key with the same request hash returns the first
 * proposal, a different hash is a key conflict.
 */
import { sql } from 'kysely';
import type { ProposalChanges, ProposalStatus } from '@ce/db/schema';
import type { OrgTransaction } from '../db/with-organisation.ts';
import { currentOrganisation } from './current-organisation.ts';

export class IdempotencyKeyConflict extends Error {
  constructor() {
    super('idempotency key already used for a different request');
  }
}

export interface NewProposalRow {
  kind: string;
  itemId: string;
  baseVersionId: string | null;
  changes: ProposalChanges;
  reason: string;
  /** U6 (FR3.2): extraction and system added to person and ai-agent. */
  origin: 'person' | 'ai-agent' | 'extraction' | 'system';
  proposerKind: 'user' | 'service-account' | 'system';
  proposerId: string;
  idempotencyKey: string;
  requestHash: string;
  /** U6 BR4.1: an assessment that comes with the proposal (a sandbox conversion), stored for revision 1. */
  assessment?: object;
  /** U9 ExtractionMark (BR6.6, BR5.3). */
  unsure?: boolean;
  reRaisedFrom?: string | null;
}

export interface ProposalRow extends Omit<
  NewProposalRow,
  | 'idempotencyKey'
  | 'requestHash'
  | 'origin'
  | 'proposerKind'
  | 'assessment'
  | 'unsure'
  | 'reRaisedFrom'
> {
  /** U9 ExtractionMark. */
  unsure: boolean;
  reRaisedFrom: string | null;
  proposalId: string;
  origin: string;
  proposerKind: string;
  status: ProposalStatus;
  createdAt: Date;
  requestHash: string;
  /** U6 BR2.7: goes up each time the proposer resubmits. */
  revision: number;
  /** U5's latest result for `assessmentRevision`; null while it is being made (BR4.1). */
  assessment: Record<string, unknown> | null;
  assessmentRevision: number | null;
  updatedAt: Date;
  /** Approvals given to the current revision (the ETag carries it, BR2.9). */
  approvalCount: number;
}

/** A proposal with its decision, if it has one (history and proposal pages). */
export interface ProposalWithDecision extends ProposalRow {
  decision: {
    deciderId: string;
    outcome: string;
    comment: string | null;
    decidedAt: Date;
    isSelfApproval: boolean;
  } | null;
}

const bareColumns = [
  'proposal_id',
  'kind',
  'item_id',
  'base_version_id',
  'changes',
  'reason',
  'origin',
  'proposer_kind',
  'proposer_id',
  'status',
  'created_at',
  'request_hash',
  'revision',
  'assessment',
  'assessment_revision',
  'updated_at',
  'unsure',
  're_raised_from',
] as const;
const plainColumns = bareColumns.map(
  (c) => `p.${c}` as const,
) as readonly `p.${(typeof bareColumns)[number]}`[];
/** Every read also counts the approvals of the current revision, for the ETag (BR2.9). */
const approvalCountExpr = sql<number>`(SELECT count(*)::int FROM approvals a
  WHERE a.proposal_id = p.proposal_id AND a.revision = p.revision)`.as('approval_count');
const columns = [...plainColumns, approvalCountExpr] as const;

interface Row {
  proposal_id: string;
  kind: string;
  item_id: string;
  base_version_id: string | null;
  changes: ProposalChanges;
  reason: string;
  origin: string;
  proposer_kind: string;
  proposer_id: string;
  status: ProposalStatus;
  created_at: Date;
  request_hash: string;
  revision: number;
  assessment: Record<string, unknown> | null;
  assessment_revision: number | null;
  updated_at: Date;
  unsure: boolean;
  re_raised_from: string | null;
  approval_count?: number;
}

const toProposal = (r: Row): ProposalRow => ({
  proposalId: r.proposal_id,
  kind: r.kind,
  itemId: r.item_id,
  baseVersionId: r.base_version_id,
  changes: r.changes,
  reason: r.reason,
  origin: r.origin,
  proposerKind: r.proposer_kind,
  proposerId: r.proposer_id,
  status: r.status,
  createdAt: r.created_at,
  requestHash: r.request_hash,
  revision: r.revision,
  assessment: r.assessment,
  assessmentRevision: r.assessment_revision,
  updatedAt: r.updated_at,
  unsure: r.unsure,
  reRaisedFrom: r.re_raised_from,
  approvalCount: r.approval_count ?? 0,
});

async function findByKey(trx: OrgTransaction, proposerId: string, key: string) {
  const row = await trx
    .selectFrom('proposals as p')
    .select(columns)
    .where('p.proposer_id', '=', proposerId)
    .where('p.idempotency_key', '=', key)
    .executeTakeFirst();
  return row && toProposal(row);
}

function replayOrConflict(existing: ProposalRow, requestHash: string) {
  if (existing.requestHash !== requestHash) throw new IdempotencyKeyConflict();
  return { proposal: existing, replayed: true };
}

export async function findProposalByKey(
  trx: OrgTransaction,
  proposerId: string,
  key: string,
  requestHash: string,
) {
  const existing = await findByKey(trx, proposerId, key);
  return existing && replayOrConflict(existing, requestHash);
}

export async function insertProposal(
  trx: OrgTransaction,
  p: NewProposalRow,
): Promise<{ proposal: ProposalRow; replayed: boolean }> {
  const replay = await findProposalByKey(trx, p.proposerId, p.idempotencyKey, p.requestHash);
  if (replay) return replay;
  const inserted = await trx
    .insertInto('proposals')
    .values({
      organisation_id: currentOrganisation(),
      kind: p.kind,
      item_id: p.itemId,
      base_version_id: p.baseVersionId,
      changes: JSON.stringify(p.changes),
      reason: p.reason,
      origin: p.origin,
      proposer_kind: p.proposerKind,
      proposer_id: p.proposerId,
      idempotency_key: p.idempotencyKey,
      request_hash: p.requestHash,
      assessment: p.assessment ? JSON.stringify(p.assessment) : null,
      assessment_revision: p.assessment ? 1 : null,
      unsure: p.unsure ?? false,
      re_raised_from: p.reRaisedFrom ?? null,
    })
    .onConflict((oc) =>
      oc.columns(['organisation_id', 'proposer_id', 'idempotency_key']).doNothing(),
    )
    .returning(bareColumns)
    .executeTakeFirst();
  if (inserted) return { proposal: toProposal(inserted), replayed: false };
  // A concurrent request with the same key won the insert: answer as a repeat of it.
  const winner = await findByKey(trx, p.proposerId, p.idempotencyKey);
  if (!winner) throw new Error('proposal insert conflicted but no proposal holds the key');
  return replayOrConflict(winner, p.requestHash);
}

function withDecisionQuery(trx: OrgTransaction) {
  return trx
    .selectFrom('proposals as p')
    .leftJoin('decisions as d', 'd.proposal_id', 'p.proposal_id')
    .select([
      ...columns,
      'd.decider_id',
      'd.outcome',
      'd.comment',
      'd.decided_at',
      'd.is_self_approval',
    ]);
}

type DecisionRow = Row & {
  decider_id: string | null;
  outcome: string | null;
  comment: string | null;
  decided_at: Date | null;
  is_self_approval: boolean | null;
};

const toProposalWithDecision = (r: DecisionRow): ProposalWithDecision => ({
  ...toProposal(r),
  decision:
    r.decider_id && r.outcome && r.decided_at
      ? {
          deciderId: r.decider_id,
          outcome: r.outcome,
          comment: r.comment,
          decidedAt: r.decided_at,
          isSelfApproval: Boolean(r.is_self_approval),
        }
      : null,
});

export async function getProposal(trx: OrgTransaction, proposalId: string) {
  const row = await withDecisionQuery(trx)
    .where('p.proposal_id', '=', proposalId)
    .executeTakeFirst();
  return row && toProposalWithDecision(row);
}

export async function lockProposal(trx: OrgTransaction, proposalId: string) {
  const row = await trx
    .selectFrom('proposals as p')
    .select(columns)
    .where('p.proposal_id', '=', proposalId)
    .forUpdate()
    .executeTakeFirst();
  return row && toProposal(row);
}

/** Every proposal on the item (open, decided or out of date), newest first. */
export async function listProposalsForItem(trx: OrgTransaction, itemId: string) {
  const rows = await withDecisionQuery(trx)
    .where('p.item_id', '=', itemId)
    .orderBy('p.created_at', 'desc')
    .execute();
  return rows.map(toProposalWithDecision);
}

/** Who is reading: a user or a service account id. */
export interface Viewer {
  kind: string;
  id: string;
  /** The effective role; a pool party is seen by Approvers and Admins (U6). */
  role?: string;
}

/**
 * W5 step 5 in SQL: an open or rejected create proposal (no item yet) is visible only to its
 * proposer and the human owners it names, directly or through a group they belong to. Filtering in
 * the query keeps pages full (review R-06).
 */
const visibleTo = (viewer: Viewer) => sql<boolean>`(
  p.kind <> 'create' OR p.status = 'approved' OR p.proposer_id = ${viewer.id}
  OR (${viewer.kind === 'user'}::boolean AND (
    p.changes->'owners' @> jsonb_build_array(jsonb_build_object('kind', 'user', 'ref_id', ${viewer.id}::text))
    OR EXISTS (
      SELECT 1 FROM group_members gm
       WHERE gm.user_id = ${viewer.id}
         AND p.changes->'owners' @> jsonb_build_array(
           jsonb_build_object('kind', 'group', 'ref_id', gm.group_id::text))
    )
  ))
  -- U6: a person who is one of the proposal's parties sees it (a pool or context party: Approvers and Admins).
  OR (${viewer.kind === 'user'}::boolean AND EXISTS (
    SELECT 1 FROM approval_parties ap
     WHERE ap.proposal_id = p.proposal_id AND ap.revision = p.revision AND (
       (ap.owner_kind = 'user' AND ap.owner_ref = ${viewer.id})
       OR (ap.owner_kind = 'group' AND ap.owner_ref IN (
             SELECT gm.group_id::text FROM group_members gm WHERE gm.user_id = ${viewer.id}))
       OR (ap.owner_kind IN ('pool', 'context') AND ${['Approver', 'Admin'].includes(viewer.role ?? '')}::boolean))
  ))
)`;

export async function listProposals(
  trx: OrgTransaction,
  options: { status?: ProposalStatus; limit: number; visibleTo: Viewer },
) {
  let query = withDecisionQuery(trx)
    .where(visibleTo(options.visibleTo))
    .orderBy('p.created_at', 'desc')
    .limit(options.limit);
  if (options.status) query = query.where('p.status', '=', options.status);
  return (await query.execute()).map(toProposalWithDecision);
}

/**
 * BR5.1: "mine" is an open or out-of-date proposal where the viewer is a required approver who has
 * not yet approved. A person's party is the person, one of their groups, the Approver and Admin
 * pool, or a context they own.
 */
const waitingForMe = (viewer: Viewer) => sql<boolean>`(
  p.status IN ('open', 'out-of-date')
  AND EXISTS (
    SELECT 1 FROM approval_parties ap
     WHERE ap.proposal_id = p.proposal_id AND ap.revision = p.revision
       AND ap.satisfied_by_approval_id IS NULL AND (
         (ap.owner_kind = 'user' AND ap.owner_ref = ${viewer.id})
         OR (ap.owner_kind = 'group' AND ap.owner_ref IN (
               SELECT gm.group_id::text FROM group_members gm WHERE gm.user_id = ${viewer.id}))
         OR (ap.owner_kind = 'pool' AND ${['Approver', 'Admin'].includes(viewer.role ?? '')}::boolean)
         OR (ap.owner_kind = 'context' AND EXISTS (
               SELECT 1 FROM items i JOIN item_versions v ON v.version_id = i.current_version_id
                WHERE i.item_id::text = ap.owner_ref AND (
                  v.owners @> jsonb_build_array(jsonb_build_object('kind', 'user', 'ref_id', ${viewer.id}::text))
                  OR EXISTS (SELECT 1 FROM group_members gm
                              WHERE gm.user_id = ${viewer.id}
                                AND v.owners @> jsonb_build_array(
                                      jsonb_build_object('kind', 'group', 'ref_id', gm.group_id::text)))))))
  )
  AND NOT EXISTS (
    SELECT 1 FROM approvals a
     WHERE a.proposal_id = p.proposal_id AND a.revision = p.revision AND a.approver_id = ${viewer.id})
)`;

/** U6 (NFR1.3): one keyset page, newest first on (created_at, proposal_id), optionally only "mine". */
export interface ProposalsPageOptions {
  viewer: Viewer;
  mine?: boolean;
  /** U19 (CC4): only proposals this person raised ("Raised by me"). */
  proposerId?: string;
  status?: ProposalStatus;
  limit: number;
  after?: { at: string; id: string };
}

/** The page query of `listProposalsPage`, unexecuted (U19 index-plan tests). */
export function proposalsPageQuery(trx: OrgTransaction, options: ProposalsPageOptions) {
  let query = withDecisionQuery(trx)
    .select(sql<string>`p.created_at::text`.as('at'))
    .where(visibleTo(options.viewer))
    .orderBy('p.created_at', 'desc')
    .orderBy('p.proposal_id', 'desc')
    .limit(options.limit + 1);
  if (options.mine) query = query.where(waitingForMe(options.viewer));
  if (options.proposerId) query = query.where('p.proposer_id', '=', options.proposerId);
  if (options.status) query = query.where('p.status', '=', options.status);
  const after = options.after;
  if (after)
    query = query.where(
      sql<boolean>`(p.created_at, p.proposal_id) < (${after.at}::timestamptz, ${after.id}::uuid)`,
    );
  return query;
}

export async function listProposalsPage(trx: OrgTransaction, options: ProposalsPageOptions) {
  const rows = await proposalsPageQuery(trx, options).execute();
  return rows.map((r) => ({ ...toProposalWithDecision(r), at: r.at }));
}

export async function getVisibleProposalRow(
  trx: OrgTransaction,
  proposalId: string,
  viewer: Viewer,
) {
  const row = await withDecisionQuery(trx)
    .where('p.proposal_id', '=', proposalId)
    .where(visibleTo(viewer))
    .executeTakeFirst();
  return row && toProposalWithDecision(row);
}

export async function setProposalStatus(
  trx: OrgTransaction,
  proposalId: string,
  status: ProposalStatus,
) {
  await trx
    .updateTable('proposals')
    .set({ status, updated_at: new Date() })
    .where('proposal_id', '=', proposalId)
    .execute();
}

/**
 * BR3.1: after an approval every other open or changes-requested proposal on the item, or a link
 * proposal naming it at its other end, is based on an old version. A re-assess request never is.
 */
export async function markOpenSiblingsOutOfDate(
  trx: OrgTransaction,
  itemId: string,
  approvedProposalId: string,
) {
  await sql`
    UPDATE proposals SET status = 'out-of-date', updated_at = now()
     WHERE status IN ('open', 'changes-requested') AND kind <> 'reassess'
       AND proposal_id <> ${approvedProposalId}::uuid
       AND (item_id = ${itemId}::uuid
            OR (kind IN ('add-link', 'remove-link') AND (
                  changes->'addLinks' @> jsonb_build_array(jsonb_build_object('toItemId', ${itemId}::text))
               OR changes->'removeLinks' @> jsonb_build_array(jsonb_build_object('toItemId', ${itemId}::text)))))
  `.execute(trx);
}

/** BR2.7: the proposer's resubmission or rebase replaces the changes and base, and raises the revision. */
export async function replaceRevision(
  trx: OrgTransaction,
  proposalId: string,
  next: { changes: ProposalChanges; baseVersionId: string | null; revision: number },
) {
  await trx
    .updateTable('proposals')
    .set({
      changes: JSON.stringify(next.changes),
      base_version_id: next.baseVersionId,
      revision: next.revision,
      status: 'open',
      assessment: null,
      assessment_revision: null,
      updated_at: new Date(),
    })
    .where('proposal_id', '=', proposalId)
    .execute();
}

/** BR4.1: store a result only if the proposal is still at `revision` and not final (NFR10.3). */
export async function storeAssessment(
  trx: OrgTransaction,
  proposalId: string,
  revision: number,
  assessment: Record<string, unknown>,
) {
  const stored = await trx
    .updateTable('proposals')
    .set({
      assessment: JSON.stringify(assessment),
      assessment_revision: revision,
      updated_at: new Date(),
    })
    .where('proposal_id', '=', proposalId)
    .where('revision', '=', revision)
    .where('status', 'in', ['open', 'changes-requested', 'out-of-date'])
    .returning('proposal_id')
    .executeTakeFirst();
  return stored !== undefined;
}
