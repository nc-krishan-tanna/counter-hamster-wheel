/**
 * Deciding on a proposal (W4; BR2.1 to BR2.7, BR3.1, BR3.3, BR1.8), in one transaction that locks
 * the item first, then the proposal, so decisions on one item queue and never deadlock
 * (reliability design, "Approval in one transaction"). Any failure rolls everything back.
 */
import type { Principal } from '../access/principal.ts';
import type { Db } from '../db/pool.ts';
import { withOrganisation, type OrgTransaction } from '../db/with-organisation.ts';
import { KnowledgeGraphWriter } from '../knowledge-graph/index.ts';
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
  outcome: 'approve' | 'reject';
  comment?: string;
  /** The proposal ETag the decider saw (C1 If-Match). */
  ifMatch: string;
}

export interface DecisionResult {
  proposal: ProposalRow;
  decision: {
    decisionId: string;
    outcome: 'approved' | 'rejected';
    comment: string | null;
    isSelfApproval: boolean;
    decidedAt: Date;
  };
  /** The new version, for an approval. */
  versionId?: string;
}

/**
 * U3 W5 (BR6.3 to BR6.5), replacing U1's owner check: the approvers the applying rule gives, for
 * an item or, for a create proposal, from its proposed owners and context.
 */
async function mayApprove(trx: OrgTransaction, userId: string, proposal: ProposalRow) {
  const changes = proposal.changes;
  const target =
    proposal.kind === 'create'
      ? {
          owners: changes.owners ?? [],
          contextId: changes.addLinks?.find((l) => l.linkType === 'in-context')?.toItemId ?? null,
        }
      : { itemId: proposal.itemId };
  return (await KnowledgeGraphWriter.approversFor(trx, target)).approvers.includes(userId);
}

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
    const item = seen.kind === 'create' ? undefined : await lockItem(trx, seen.itemId);
    const proposal = await lockProposal(trx, input.proposalId);
    if (!proposal) throw notFound();

    if (!(await mayApprove(trx, principal.id, proposal))) throw new ProblemError('not-an-approver');

    if (proposal.status === 'out-of-date') throw new ProblemError('proposal-out-of-date');
    if (proposal.status !== 'open') throw new ProblemError('already-decided'); // BR2.6
    if (input.ifMatch !== etagOf(proposal)) throw new ProblemError('precondition-failed');

    if (input.outcome === 'reject') {
      const comment = input.comment?.trim();
      if (!comment) throw new ProblemError('reason-required'); // BR2.5
      const decision = await insertDecision(trx, {
        proposalId: proposal.proposalId,
        deciderId: principal.id,
        outcome: 'rejected',
        comment,
        isSelfApproval: proposal.proposerId === principal.id,
      });
      await setProposalStatus(trx, proposal.proposalId, 'rejected');
      return {
        kind: 'decided' as const,
        proposal: { ...proposal, status: 'rejected' as const },
        decision: {
          ...decision,
          outcome: 'rejected' as const,
          comment,
          isSelfApproval: proposal.proposerId === principal.id,
        },
      };
    }

    // BR2.7: an approval must be based on the item's current version.
    if (item && item.currentVersionId !== proposal.baseVersionId) {
      await setProposalStatus(trx, proposal.proposalId, 'out-of-date');
      return { kind: 'out-of-date' as const };
    }
    return {
      kind: 'decided' as const,
      ...(await approve(trx, principal, proposal, input.comment)),
    };
  });

  // The out-of-date status is committed above; only then is the approval refused.
  if (result.kind === 'out-of-date') throw new ProblemError('proposal-out-of-date');
  return result;
}

async function approve(
  trx: OrgTransaction,
  principal: Principal,
  proposal: ProposalRow,
  rawComment: string | undefined,
) {
  const selfApproved = proposal.proposerId === principal.id; // BR2.4
  const comment = rawComment?.trim() || null;
  const decision = await insertDecision(trx, {
    proposalId: proposal.proposalId,
    deciderId: principal.id,
    outcome: 'approved',
    comment,
    isSelfApproval: selfApproved,
  });

  // U3 W1: the version, links, review date and search row, in this decision's transaction.
  const { versionId } = await KnowledgeGraphWriter.applyApprovedChange(trx, {
    proposalId: proposal.proposalId,
    approvedBy: principal.id,
    flags: selfApproved ? ['self-approved'] : [],
  });
  await setProposalStatus(trx, proposal.proposalId, 'approved');
  await markOpenSiblingsOutOfDate(trx, proposal.itemId, proposal.proposalId);

  return {
    proposal: { ...proposal, status: 'approved' as const },
    decision: { ...decision, outcome: 'approved' as const, comment, isSelfApproval: selfApproved },
    versionId,
  };
}
