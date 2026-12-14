/**
 * Supporting a proposal and the re-assess loop (BR8.1 to BR8.5). Support never approves. When a
 * proposal held back, or rejected, by a higher-level context's rule gathers enough supporters, one
 * `reassess` request goes to that context's owners, once, while the proposal's lock is held.
 */
import { createHash } from 'node:crypto';
import type { ProposalChanges } from '@ce/db/schema';
import type { Principal } from '../access/principal.ts';
import type { Db } from '../db/pool.ts';
import { withOrganisation, type OrgTransaction } from '../db/with-organisation.ts';
import { ProblemError, notFound } from '../domain/errors.ts';
import { isUuid } from '../domain/proposal-schema.ts';
import { getProposal, insertProposal, lockProposal } from '../repo/proposals.ts';
import { ROLE_WEIGHT, TEXT_LIMITS } from './constants.ts';
import { ensureParties, governingContext } from './parties.ts';
import {
  countActivePeople,
  findReassessLink,
  getSupportSettings,
  insertReassessLink,
  insertSupport,
  listSupports,
  teamOf,
  type SupportRole,
  type SupportSettings,
} from './repo.ts';

/** BR8.4: the smaller of the supporter count and the share of active people (rounded up), never below 1. */
export const thresholdOf = (s: SupportSettings, activePeople: number) =>
  Math.max(1, Math.min(s.supporterCount, Math.ceil((activePeople * s.activePeoplePercent) / 100)));

/** BR8.2: supporters by role and team, and the role-weighted score. */
export async function supportSummary(trx: OrgTransaction, proposalId: string) {
  const supports = await listSupports(trx, proposalId);
  const byRole: Record<string, number> = {};
  const byTeam: Record<string, number> = {};
  for (const s of supports) {
    byRole[s.role] = (byRole[s.role] ?? 0) + 1;
    if (s.teamId) byTeam[s.teamId] = (byTeam[s.teamId] ?? 0) + 1;
  }
  return {
    count: supports.length,
    byRole,
    byTeam,
    score: supports.reduce((sum, s) => sum + ROLE_WEIGHT[s.role], 0),
    comments: supports.flatMap((s) => (s.comment ? [s.comment] : [])),
  };
}

const roleOf = (principal: Principal): SupportRole => {
  const role = principal.role.toLowerCase();
  return role === 'admin' || role === 'approver' || role === 'contributor' ? role : 'reader';
};

export async function addSupport(
  db: Db,
  principal: Principal,
  input: { proposalId: string; comment?: string },
) {
  if (principal.kind !== 'user') throw new ProblemError('forbidden');
  if (!isUuid(input.proposalId)) throw notFound();
  const comment = input.comment?.trim() || null;
  if (comment && comment.length > TEXT_LIMITS.comment)
    throw new ProblemError('validation-failed', [{ field: 'comment', message: 'Too long.' }]);

  return withOrganisation(db, principal.organisationId, async (trx) => {
    // Support takes only the proposal's lock (BR2.9).
    const seen = await getProposal(trx, input.proposalId);
    if (!seen) throw notFound();
    const proposal = await lockProposal(trx, input.proposalId);
    if (!proposal) throw notFound();
    if (proposal.status === 'approved' || proposal.status === 'withdrawn')
      throw new ProblemError('already-decided'); // BR2.10

    const added = await insertSupport(trx, {
      proposalId: proposal.proposalId,
      userId: principal.id,
      role: roleOf(principal),
      teamId: await teamOf(trx, principal.id),
      comment,
    });
    if (!added) throw new ProblemError('conflict'); // BR8.1

    const summary = await supportSummary(trx, proposal.proposalId);
    const reassessProposalId = await reassessIfDue(trx, proposal, summary);
    return { ...summary, ...(reassessProposalId ? { reassessProposalId } : {}) };
  });
}

/** BR8.3 and BR8.5, inside the proposal's lock: returns the re-assess request's id, new or existing. */
async function reassessIfDue(
  trx: OrgTransaction,
  proposal: NonNullable<Awaited<ReturnType<typeof lockProposal>>>,
  summary: { count: number; comments: string[] },
) {
  if (proposal.kind === 'reassess') return undefined;
  const existing = await findReassessLink(trx, proposal.proposalId);
  if (existing) return existing.reassessProposalId;

  const { contextId, ownerIds } = await governingContext(trx, proposal);
  if (!contextId) return undefined;
  const heldBack = ['open', 'changes-requested', 'out-of-date'].includes(proposal.status);
  let rejectedByContext = false;
  if (proposal.status === 'rejected') {
    const d = await trx
      .selectFrom('decisions')
      .select(['capacity', 'decider_id'])
      .where('proposal_id', '=', proposal.proposalId)
      .executeTakeFirst();
    rejectedByContext = d?.capacity === 'context-owner' || (d ? ownerIds.has(d.decider_id) : false);
  }
  if (!heldBack && !rejectedByContext) return undefined;

  const threshold = thresholdOf(await getSupportSettings(trx), await countActivePeople(trx));
  if (summary.count < threshold) return undefined;

  const context = await trx
    .selectFrom('items')
    .select('current_version_id')
    .where('item_id', '=', contextId)
    .executeTakeFirst();
  const key = `reassess:${proposal.proposalId}`;
  const { proposal: request } = await insertProposal(trx, {
    kind: 'reassess',
    itemId: contextId,
    baseVersionId: context?.current_version_id ?? null,
    changes: {
      originalProposalId: proposal.proposalId,
      comments: summary.comments,
    } as unknown as ProposalChanges,
    reason: 'Supporters ask for this context to be re-assessed',
    origin: 'system',
    proposerKind: 'system',
    proposerId: 'system',
    idempotencyKey: key,
    requestHash: createHash('sha256').update(key).digest('hex'),
  });
  await ensureParties(trx, request);
  await insertReassessLink(trx, {
    originalProposalId: proposal.proposalId,
    contextItemId: contextId,
    reassessProposalId: request.proposalId,
  });
  return request.proposalId;
}
