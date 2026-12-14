/**
 * Reroute (BR6.1, NFR10.4): called by U3's `user.deactivated` handler, in its transaction, for the
 * items it changed. Every waiting proposal gets its parties worked out again: a leaver's party goes,
 * the others stay, an item left with nobody goes to the Approvers and Admins, and an approval
 * already given keeps its party. Idempotent: a proposal whose parties did not change is not touched.
 */
import type { OrgTransaction } from '../db/with-organisation.ts';
import { lockProposal } from '../repo/proposals.ts';
import { replaceParties } from './parties.ts';

const WAITING = ['open', 'changes-requested', 'out-of-date'] as const;

/**
 * shortcut: recomputes every waiting proposal of the organisation rather than only those the
 * changed items reach through the context chain; narrow it when waiting proposals pass a few thousand.
 */
export async function reroute(trx: OrgTransaction, itemIds: string[]): Promise<number> {
  if (itemIds.length === 0) return 0;
  const waiting = await trx
    .selectFrom('proposals')
    .select('proposal_id')
    .where('status', 'in', [...WAITING])
    .where('kind', '<>', 'reassess')
    .orderBy('proposal_id')
    .execute();
  let rerouted = 0;
  // Only proposal locks, in ascending id; the item locks are already held by the caller.
  for (const { proposal_id } of waiting) {
    const p = await lockProposal(trx, proposal_id);
    if (!p || !(WAITING as readonly string[]).includes(p.status)) continue;
    await replaceParties(trx, p, { keepApprovals: true });
    rerouted += 1;
  }
  return rerouted;
}
