/** Withdrawing a proposal (BR2.8, BR2.11): its proposer, or an Admin when the proposer is deactivated. */
import type { Principal } from '../access/principal.ts';
import type { Db } from '../db/pool.ts';
import { withOrganisation } from '../db/with-organisation.ts';
import { ProblemError, notFound } from '../domain/errors.ts';
import { isUuid } from '../domain/proposal-schema.ts';
import { insertDecision } from '../repo/decisions.ts';
import { lockItem } from '../repo/items.ts';
import { getProposal, lockProposal, setProposalStatus } from '../repo/proposals.ts';
import { ensureParties } from './parties.ts';

export async function withdraw(db: Db, principal: Principal, input: { proposalId: string }) {
  if (principal.kind !== 'user') throw new ProblemError('forbidden');
  if (!isUuid(input.proposalId)) throw notFound();
  return withOrganisation(db, principal.organisationId, async (trx) => {
    const seen = await getProposal(trx, input.proposalId);
    if (!seen) throw notFound();
    // Locks: the items in ascending id, then the proposal.
    const parties = await ensureParties(trx, seen);
    const itemIds = [...new Set(parties.map((p) => p.itemId))]
      .filter((id) => seen.kind !== 'create' || id !== seen.itemId)
      .sort();
    for (const id of itemIds) await lockItem(trx, id);
    const proposal = await lockProposal(trx, input.proposalId);
    if (!proposal) throw notFound();

    const mayAct =
      proposal.proposerId === principal.id ||
      (principal.role === 'Admin' &&
        (await proposerIsGone(trx, proposal.proposerId, proposal.proposerKind)));
    if (!mayAct) throw new ProblemError('forbidden');
    if (!['open', 'changes-requested', 'out-of-date'].includes(proposal.status))
      throw new ProblemError('already-decided');

    await insertDecision(trx, {
      proposalId: proposal.proposalId,
      deciderId: principal.id,
      outcome: 'withdrawn',
      comment: null,
      isSelfApproval: false,
      capacity: proposal.proposerId === principal.id ? 'owner' : 'admin',
    });
    await setProposalStatus(trx, proposal.proposalId, 'withdrawn');
    return { ...proposal, status: 'withdrawn' as const };
  });
}

async function proposerIsGone(
  trx: Parameters<Parameters<typeof withOrganisation>[2]>[0],
  proposerId: string,
  kind: string,
) {
  if (kind !== 'user') return false;
  const row = await trx
    .selectFrom('user')
    .select('status')
    .where('id', '=', proposerId)
    .executeTakeFirst();
  return row?.status !== 'active';
}
