import type { OrgTransaction } from '../db/with-organisation.ts';
import { currentOrganisation } from './current-organisation.ts';

export interface NewDecision {
  proposalId: string;
  deciderId: string;
  outcome: 'approved' | 'rejected' | 'withdrawn';
  comment: string | null;
  isSelfApproval: boolean;
  /** U6: in what capacity the decider acted; `context-owner` marks a context's own rule (BR8.3). */
  capacity?: 'owner' | 'context-owner' | 'approver' | 'admin';
  isOverride?: boolean;
  /** U6 BR2.5: the owners an Admin override stood in for. */
  onBehalfOf?: string[];
}

/** The single decision on a proposal (`decisions.proposal_id` is unique: BR2.6). */
export async function insertDecision(trx: OrgTransaction, d: NewDecision) {
  return trx
    .insertInto('decisions')
    .values({
      organisation_id: currentOrganisation(),
      proposal_id: d.proposalId,
      decider_id: d.deciderId,
      outcome: d.outcome,
      comment: d.comment,
      is_self_approval: d.isSelfApproval,
      capacity: d.capacity ?? null,
      is_override: d.isOverride ?? false,
      on_behalf_of: d.onBehalfOf ? JSON.stringify(d.onBehalfOf) : null,
    })
    .returning(['decision_id as decisionId', 'decided_at as decidedAt'])
    .executeTakeFirstOrThrow();
}
