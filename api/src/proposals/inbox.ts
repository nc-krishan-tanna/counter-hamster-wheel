/** The reviews inbox and the proposal page's U6 additions (BR5.1, NFR1.3): parties, approvals, change requests, support. */
import type { ProposalStatus } from '@ce/db/schema';
import type { Principal } from '../access/principal.ts';
import type { Db } from '../db/pool.ts';
import { withOrganisation } from '../db/with-organisation.ts';
import { proposalSightings, seesSources } from '../extraction/index.ts';
import { decodeKeyset, dropAt, encodeKeyset, pageOf } from '../repo/page.ts';
import { listProposalsPage, type ProposalRow } from '../repo/proposals.ts';
import { buildParties } from './parties.ts';
import { listApprovals, listChangeRequests, listParties } from './repo.ts';
import { supportSummary } from './support.ts';

/**
 * One keyset page, newest first; `mine` is what waits for the caller; U19 (CC4) `proposer: 'me'`
 * is what the caller raised.
 */
export async function listInbox(
  db: Db,
  principal: Principal,
  options: {
    status?: ProposalStatus;
    mine?: boolean;
    proposer?: 'me';
    limit: number;
    cursor?: string;
  },
) {
  const rows = await withOrganisation(
    db,
    principal.organisationId,
    (trx) =>
      listProposalsPage(trx, {
        viewer: principal,
        ...(options.mine ? { mine: true } : {}),
        ...(options.proposer === 'me' ? { proposerId: principal.id } : {}),
        ...(options.status ? { status: options.status } : {}),
        limit: options.limit,
        ...(options.cursor ? { after: decodeKeyset(options.cursor) } : {}),
      }),
    { readOnly: principal.readOnly },
  );
  const page = pageOf(rows, options.limit, (last) => encodeKeyset(last.at, last.proposalId));
  return { proposals: page.items.map(dropAt), nextCursor: page.nextCursor };
}

/** BR2.2, BR2.9, BR8.2: what the proposal page shows beside the proposal itself. */
export async function proposalDetail(db: Db, principal: Principal, proposal: ProposalRow) {
  return withOrganisation(
    db,
    principal.organisationId,
    async (trx) => {
      // A read-only transaction cannot store them: show the stored ones, or what they would be.
      const stored = await listParties(trx, proposal.proposalId, proposal.revision);
      const parties =
        stored.length > 0
          ? stored
          : (await buildParties(trx, proposal)).map((p) => ({ ...p, satisfiedByApprovalId: null }));
      return {
        parties: parties.map((p) => ({
          itemId: p.itemId,
          ownerKind: p.ownerKind,
          ownerRef: p.ownerRef,
          approved: p.satisfiedByApprovalId !== null,
        })),
        approvals: (await listApprovals(trx, proposal.proposalId)).map((a) => ({
          approvalId: a.approvalId,
          revision: a.revision,
          approverId: a.approverId,
          isSelfApproval: a.isSelfApproval,
          isOverride: a.isOverride,
          comment: a.comment,
          approvedAt: a.approvedAt,
        })),
        changeRequests: await listChangeRequests(trx, proposal.proposalId),
        support: await supportSummary(trx, proposal.proposalId),
        // U9 BR7.1: the count for all; sources for Admins and the proposal's parties.
        sightings: await proposalSightings(
          trx,
          proposal.proposalId,
          await seesSources(
            trx,
            principal,
            parties.flatMap((p) =>
              (p.ownerKind === 'user' || p.ownerKind === 'group') && p.ownerRef
                ? [{ kind: p.ownerKind, ref_id: p.ownerRef }]
                : [],
            ),
            { pool: parties.some((p) => p.ownerKind === 'pool') },
          ),
        ),
      };
    },
    { readOnly: principal.readOnly },
  );
}
