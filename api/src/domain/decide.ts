/**
 * Deciding on a proposal (W4; BR2.1 to BR2.9, BR3.1, BR3.3, BR1.8), in one transaction that locks
 * the items first (ascending), then the proposal, so decisions on one item queue and never
 * deadlock (reliability design, "Approval in one transaction"). Any failure rolls everything back.
 *
 * U6: a proposal has one approval party per owner entry. One decision satisfies every open party
 * the decider stands for; the change is applied only when every item is satisfied, and the last
 * approval is the one that applies it.
 */
import type { Principal } from '../access/principal.ts';
import type { Db } from '../db/pool.ts';
import { withOrganisation } from '../db/with-organisation.ts';
import { onProposalApplied } from '../extraction/index.ts';
import { KnowledgeGraphWriter } from '../knowledge-graph/index.ts';
import {
  ensureParties,
  governingContext,
  groupBy,
  isSatisfied,
  openPartiesFor,
  type PartyRow,
} from '../proposals/parties.ts';
import {
  insertApproval,
  insertChangeRequest,
  listApprovals,
  satisfyParties,
} from '../proposals/repo.ts';
import { insertDecision } from '../repo/decisions.ts';
import { lockItem } from '../repo/items.ts';
import {
  getProposal,
  lockProposal,
  markOpenSiblingsOutOfDate,
  setProposalStatus,
  type ProposalRow,
} from '../repo/proposals.ts';
import { etagOf } from './etag.ts';
import { ProblemError, notFound } from './errors.ts';
import { isUuid } from './proposal-schema.ts';

export interface DecisionInput {
  proposalId: string;
  outcome: 'approve' | 'reject' | 'request-changes';
  comment?: string;
  /** The proposal ETag the decider saw (C1 If-Match). */
  ifMatch: string;
  /** BR2.8: the current version the decider chose to keep, for a proposal that went out of date. */
  winningVersionId?: string;
  /** BR2.5: an Admin approves for owners who cannot; needs a reason. */
  override?: boolean;
}

export interface RemainingParty {
  itemId: string;
  ownerKind: string;
  ownerRef: string | null;
}

export interface DecisionResult {
  proposal: ProposalRow;
  decision: {
    /** The decision's id; for a non-final outcome, the approval's or change request's id. */
    decisionId: string;
    /** `pending` is an approval recorded while other parties are still to approve. */
    outcome: 'approved' | 'rejected' | 'pending' | 'changes-requested';
    comment: string | null;
    isSelfApproval: boolean;
    decidedAt: Date;
  };
  /** The new version, for the approval that applied the change. */
  versionId?: string;
  /** The parties still to approve, after an approval that did not finish the proposal. */
  remaining?: RemainingParty[];
}

const remainingOf = (parties: PartyRow[]): RemainingParty[] => {
  const unsatisfiedItems = new Set(
    [...groupBy(parties, (p) => p.itemId)]
      .filter(([, list]) => !isSatisfied(list))
      .map(([itemId]) => itemId),
  );
  return parties
    .filter((p) => !p.satisfiedByApprovalId && unsatisfiedItems.has(p.itemId))
    .map((p) => ({ itemId: p.itemId, ownerKind: p.ownerKind, ownerRef: p.ownerRef }));
};

export async function decide(
  db: Db,
  principal: Principal,
  input: DecisionInput,
): Promise<DecisionResult> {
  if (principal.kind !== 'user') throw new ProblemError('not-an-approver'); // BR2.2
  if (!isUuid(input.proposalId)) throw notFound();

  const result = await withOrganisation(db, principal.organisationId, async (trx) => {
    const seen = await getProposal(trx, input.proposalId);
    if (!seen) throw notFound();
    const parties0 = await ensureParties(trx, seen);
    // Lock order: the items in ascending id, then the proposal.
    const itemIds = [
      ...new Set(parties0.map((p) => p.itemId).concat(seen.kind === 'create' ? [] : [seen.itemId])),
    ]
      .filter((id) => seen.kind !== 'create' || id !== seen.itemId)
      .sort();
    const items = new Map<string, Awaited<ReturnType<typeof lockItem>>>();
    for (const id of itemIds) items.set(id, await lockItem(trx, id));
    const proposal = await lockProposal(trx, input.proposalId);
    if (!proposal) throw notFound();
    const item = items.get(proposal.itemId);

    // Authorised inside the lock: a party of the proposal (satisfied or not), or an Admin.
    const parties = await ensureParties(trx, proposal);
    const isAdmin = principal.role === 'Admin';
    const anyParty = await openPartiesFor(
      trx,
      parties.map((p) => ({ ...p, satisfiedByApprovalId: null })),
      principal.id,
    );
    if (anyParty.length === 0 && !isAdmin) throw new ProblemError('not-an-approver');

    // BR2.6: a finished proposal is final.
    if (['approved', 'rejected', 'withdrawn'].includes(proposal.status))
      throw new ProblemError('already-decided');
    // BR2.7: after a change request only the proposer acts (resubmit or withdraw), never a decider.
    if (proposal.status === 'changes-requested') throw new ProblemError('conflict');

    const prior = await listApprovals(trx, proposal.proposalId, proposal.revision);
    const mine = await openPartiesFor(trx, parties, principal.id);
    // BR2.5: an Admin who is no open party, or who asks for it, acts as an override.
    if (input.override && !isAdmin) throw new ProblemError('not-an-approver');
    const override =
      input.outcome === 'approve' && isAdmin && (input.override === true || mine.length === 0);
    // One approval per person and revision, and one override per Admin: an Admin who approved as a
    // party may still override later.
    if (
      input.outcome === 'approve' &&
      prior.some((a) => a.approverId === principal.id && a.isOverride === override)
    )
      throw new ProblemError('already-decided');

    if (proposal.status === 'out-of-date' && input.outcome === 'approve') {
      if (!item || input.winningVersionId !== item.currentVersionId)
        throw new ProblemError('proposal-out-of-date');
    }
    if (input.ifMatch !== etagOf(proposal)) throw new ProblemError('precondition-failed');

    const comment = input.comment?.trim() || null;
    const selfApproved = proposal.proposerId === principal.id; // BR2.4

    if (input.outcome === 'reject' || input.outcome === 'request-changes') {
      if (!comment) throw new ProblemError('reason-required'); // BR2.5
      if (input.outcome === 'request-changes') {
        const id = await insertChangeRequest(trx, {
          proposalId: proposal.proposalId,
          revision: proposal.revision,
          requestedBy: principal.id,
          reason: comment,
        });
        await setProposalStatus(trx, proposal.proposalId, 'changes-requested');
        return {
          kind: 'decided' as const,
          proposal: { ...proposal, status: 'changes-requested' as const },
          decision: {
            decisionId: id,
            outcome: 'changes-requested' as const,
            comment,
            isSelfApproval: false,
            decidedAt: new Date(),
          },
        };
      }
      const decision = await insertDecision(trx, {
        proposalId: proposal.proposalId,
        deciderId: principal.id,
        outcome: 'rejected',
        comment,
        isSelfApproval: selfApproved,
        // BR8.3: a rejection by an owner of the governing context is recorded as such.
        capacity:
          isAdmin && mine.length === 0
            ? 'admin'
            : (await governingContext(trx, proposal)).ownerIds.has(principal.id)
              ? 'context-owner'
              : 'owner',
      });
      await setProposalStatus(trx, proposal.proposalId, 'rejected');
      return {
        kind: 'decided' as const,
        proposal: { ...proposal, status: 'rejected' as const },
        decision: {
          ...decision,
          outcome: 'rejected' as const,
          comment,
          isSelfApproval: selfApproved,
        },
      };
    }

    // BR2.7: an approval must be based on the item's current version, unless the decider chose it.
    const stale =
      item !== undefined &&
      proposal.kind !== 'create' &&
      proposal.kind !== 'reassess' && // BR3.1: a re-assess request is never out of date
      item.currentVersionId !== proposal.baseVersionId;
    const confirmed = stale && input.winningVersionId === item.currentVersionId;
    if (stale && !confirmed) {
      await setProposalStatus(trx, proposal.proposalId, 'out-of-date');
      return { kind: 'out-of-date' as const };
    }

    if (override && !comment) throw new ProblemError('reason-required'); // BR2.5
    const stands = override ? parties.filter((p) => !p.satisfiedByApprovalId) : mine;
    const satisfied = stands.map((p) => ({
      itemId: p.itemId,
      ownerKind: p.ownerKind,
      ownerRef: p.ownerRef,
    }));
    const approvalId = await insertApproval(trx, {
      proposalId: proposal.proposalId,
      revision: proposal.revision,
      approverId: principal.id,
      onBehalfOf: override ? stands.flatMap((p) => (p.ownerRef ? [p.ownerRef] : [])) : undefined,
      isSelfApproval: selfApproved,
      isOverride: override,
      overrideReason: override ? (comment ?? undefined) : undefined,
      comment,
      satisfied,
    });
    await satisfyParties(
      trx,
      stands.map((p) => p.partyId),
      approvalId,
    );
    const now = parties.map((p) =>
      stands.some((s) => s.partyId === p.partyId) ? { ...p, satisfiedByApprovalId: approvalId } : p,
    );

    if (!isSatisfied(now)) {
      return {
        kind: 'decided' as const,
        proposal: { ...proposal, approvalCount: proposal.approvalCount + 1 },
        decision: {
          decisionId: approvalId,
          outcome: 'pending' as const,
          comment,
          isSelfApproval: selfApproved,
          decidedAt: new Date(),
        },
        remaining: remainingOf(now),
      };
    }

    const capacity = override
      ? ('admin' as const)
      : stands.some((p) => p.ownerKind === 'context')
        ? ('context-owner' as const)
        : stands.every((p) => p.ownerKind === 'pool')
          ? ('approver' as const)
          : ('owner' as const);
    const decision = await insertDecision(trx, {
      proposalId: proposal.proposalId,
      deciderId: principal.id,
      outcome: 'approved',
      comment,
      isSelfApproval: selfApproved,
      capacity,
      isOverride: override,
      ...(override ? { onBehalfOf: stands.flatMap((p) => (p.ownerRef ? [p.ownerRef] : [])) } : {}),
    });
    // BR8.3: approving a re-assess request records that the owners re-assessed; it applies nothing.
    if (proposal.kind === 'reassess') {
      await setProposalStatus(trx, proposal.proposalId, 'approved');
      return {
        kind: 'decided' as const,
        proposal: {
          ...proposal,
          status: 'approved' as const,
          approvalCount: proposal.approvalCount + 1,
        },
        decision: {
          ...decision,
          outcome: 'approved' as const,
          comment,
          isSelfApproval: selfApproved,
        },
      };
    }
    // U3 W1: the version, links, review date and search row, in this decision's transaction.
    const { versionId } = await KnowledgeGraphWriter.applyApprovedChange(trx, {
      proposalId: proposal.proposalId,
      approvedBy: principal.id,
      approvals: [
        ...prior.map((a) => ({
          approverId: a.approverId,
          isSelfApproval: a.isSelfApproval,
          isOverride: a.isOverride,
        })),
        { approverId: principal.id, isSelfApproval: selfApproved, isOverride: override },
      ],
      ...(confirmed ? { confirmedReplaces: input.winningVersionId } : {}),
    });
    // U9 BR7.4: an extracted proposal's sources and sightings move to the item, in this transaction.
    if (proposal.origin === 'extraction')
      await onProposalApplied(trx, proposal.proposalId, proposal.itemId);
    await setProposalStatus(trx, proposal.proposalId, 'approved');
    await markOpenSiblingsOutOfDate(trx, proposal.itemId, proposal.proposalId);
    return {
      kind: 'decided' as const,
      proposal: {
        ...proposal,
        status: 'approved' as const,
        approvalCount: proposal.approvalCount + 1,
      },
      decision: {
        ...decision,
        outcome: 'approved' as const,
        comment,
        isSelfApproval: selfApproved,
      },
      versionId,
    };
  });

  // The out-of-date status is committed above; only then is the approval refused.
  if (result.kind === 'out-of-date') throw new ProblemError('proposal-out-of-date');
  return result;
}
