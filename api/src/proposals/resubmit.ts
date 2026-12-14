/**
 * Resubmitting a proposal (BR2.7, BR3.1): its proposer replaces the changes after a change request,
 * or rebases an out-of-date proposal onto the item's current version. The revision rises, earlier
 * approvals stop counting (they belong to the earlier revision), the parties are worked out again
 * and the assessment is queued again.
 */
import type { ProposalChanges } from '@ce/db/schema';
import type { Principal } from '../access/principal.ts';
import type { Db } from '../db/pool.ts';
import { withOrganisation, type OrgTransaction } from '../db/with-organisation.ts';
import { etagOf } from '../domain/etag.ts';
import { ProblemError, notFound } from '../domain/errors.ts';
import { isUuid, validateShape } from '../domain/proposal-schema.ts';
import { validateAgainstData } from '../domain/propose.ts';
import type { JobQueue } from '../jobs/job-queue.ts';
import { lockItem } from '../repo/items.ts';
import { getProposal, lockProposal, replaceRevision } from '../repo/proposals.ts';
import { REASSESS_JOB } from './constants.ts';
import { ensureParties } from './parties.ts';

export interface ResubmitInput {
  proposalId: string;
  changes: ProposalChanges;
  ifMatch: string;
}

export async function resubmit(
  db: Db,
  principal: Principal,
  input: ResubmitInput & { queue?: Pick<JobQueue, 'enqueue'> },
) {
  if (principal.kind !== 'user') throw new ProblemError('forbidden');
  if (!isUuid(input.proposalId)) throw notFound();
  return withOrganisation(db, principal.organisationId, (trx) =>
    resubmitInTransaction(trx, principal, input),
  );
}

/**
 * The resubmission in the caller's transaction. U19 (CC13): a draft's submission passes no
 * If-Match (`ifMatch` undefined): the proposal is locked here and its state checked instead.
 */
export async function resubmitInTransaction(
  trx: OrgTransaction,
  principal: Principal,
  input: Omit<ResubmitInput, 'ifMatch'> & {
    ifMatch: string | undefined;
    queue?: Pick<JobQueue, 'enqueue'>;
  },
) {
  const seen = await getProposal(trx, input.proposalId);
  if (!seen) throw notFound();
  const itemIds = seen.kind === 'create' ? [] : [seen.itemId];
  const items = [];
  for (const id of itemIds) items.push(await lockItem(trx, id));
  const proposal = await lockProposal(trx, input.proposalId);
  if (!proposal) throw notFound();

  if (proposal.proposerId !== principal.id) throw new ProblemError('forbidden');
  if (['approved', 'rejected', 'withdrawn'].includes(proposal.status))
    throw new ProblemError('already-decided');
  if (proposal.status === 'open') throw new ProblemError('conflict'); // nothing to resubmit
  if (input.ifMatch !== undefined && input.ifMatch !== etagOf(proposal))
    throw new ProblemError('precondition-failed');

  // A rebase is against the current version; a create has no base.
  const baseVersionId = proposal.kind === 'create' ? null : (items[0]?.currentVersionId ?? null);
  const shapeInput = {
    kind: proposal.kind,
    itemId: proposal.kind === 'create' ? undefined : proposal.itemId,
    baseVersionId: baseVersionId ?? undefined,
    reason: proposal.reason,
    changes: input.changes,
  } as Parameters<typeof validateShape>[0];
  const shape = validateShape(shapeInput);
  if (shape.errors.length > 0) throw new ProblemError('validation-failed', shape.errors);
  const errors = await validateAgainstData(trx, shapeInput as never, shape.changes);
  if (errors.length > 0) throw new ProblemError('validation-failed', errors);

  const revision = proposal.revision + 1;
  await replaceRevision(trx, proposal.proposalId, {
    changes: shape.changes,
    baseVersionId,
    revision,
  });
  const next = await getProposal(trx, proposal.proposalId);
  if (!next) throw notFound();
  await ensureParties(trx, next);
  if (input.queue)
    await input.queue.enqueue(
      trx,
      REASSESS_JOB,
      { proposalId: next.proposalId, revision },
      { idempotencyKey: `${next.proposalId}:${revision}` },
    );
  return next;
}
