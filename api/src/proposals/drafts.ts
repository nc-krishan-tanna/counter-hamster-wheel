/** Drafts (BR1.7): private to their creator, and a proposal only when submitted. */
import type { Principal } from '../access/principal.ts';
import { canPropose } from '../access/principal.ts';
import type { Db } from '../db/pool.ts';
import { withOrganisation, type OrgTransaction } from '../db/with-organisation.ts';
import { ProblemError, notFound } from '../domain/errors.ts';
import { isUuid } from '../domain/proposal-schema.ts';
import { proposeInTransaction, type ProposeOptions } from '../domain/propose.ts';
import { getProposal } from '../repo/proposals.ts';
import {
  deleteDraft,
  getDraft,
  insertDraft,
  listDrafts,
  updateDraft,
  type DraftFields,
  type DraftRow,
} from './repo.ts';
import { resubmitInTransaction } from './resubmit.ts';

const KINDS = ['create', 'change', 'add-link', 'remove-link'];
const MAX_CHANGES_CHARS = 200_000;

function checked(principal: Principal, input: DraftFields): DraftFields {
  if (principal.kind !== 'user' || !canPropose(principal)) throw new ProblemError('forbidden');
  if (!KINDS.includes(input.kind))
    throw new ProblemError('validation-failed', [
      { field: 'kind', message: 'Must be one of create, change, add-link, remove-link.' },
    ]);
  if (
    !input.changes ||
    typeof input.changes !== 'object' ||
    JSON.stringify(input.changes).length > MAX_CHANGES_CHARS
  )
    throw new ProblemError('validation-failed', [
      { field: 'changes', message: 'Not valid or too large.' },
    ]);
  return input;
}

const idOr404 = (id: string) => {
  if (!isUuid(id)) throw notFound();
  return id;
};

/** U14 (C7 additive): the person's draft, made in the caller's transaction (WF4 step 6). */
export async function createDraftInTransaction(
  trx: OrgTransaction,
  principal: Principal,
  input: DraftFields,
) {
  const fields = checked(principal, input);
  await checkRevises(trx, fields);
  return insertDraft(trx, principal.id, fields);
}

/**
 * U14 (C7 additive, system use by the conversation expiry): removes these drafts of the
 * transaction's organisation; an id already gone (submitted, deleted) is skipped. The count removed.
 */
export async function discardDraftsInTransaction(trx: OrgTransaction, draftIds: string[]) {
  const ids = draftIds.filter(isUuid);
  if (ids.length === 0) return 0;
  const r = await trx.deleteFrom('drafts').where('draft_id', 'in', ids).executeTakeFirst();
  return Number(r.numDeletedRows);
}

export const saveDraft = (db: Db, principal: Principal, input: DraftFields) =>
  withOrganisation(db, principal.organisationId, (trx) =>
    createDraftInTransaction(trx, principal, input),
  );

export const listDraftsFor = (db: Db, principal: Principal) =>
  withOrganisation(db, principal.organisationId, (trx) => listDrafts(trx, principal.id));

export async function getDraftFor(db: Db, principal: Principal, draftId: string) {
  idOr404(draftId);
  const draft = await withOrganisation(db, principal.organisationId, (trx) =>
    getDraft(trx, principal.id, draftId),
  );
  if (!draft) throw notFound();
  return draft;
}

export async function updateDraftFor(
  db: Db,
  principal: Principal,
  draftId: string,
  input: DraftFields,
) {
  idOr404(draftId);
  const draft = await withOrganisation(db, principal.organisationId, async (trx) => {
    const fields = checked(principal, input);
    await checkRevises(trx, fields);
    return updateDraft(trx, principal.id, draftId, fields);
  });
  if (!draft) throw notFound();
  return draft;
}

export async function deleteDraftFor(db: Db, principal: Principal, draftId: string) {
  idOr404(draftId);
  const removed = await withOrganisation(db, principal.organisationId, (trx) =>
    deleteDraft(trx, principal.id, draftId),
  );
  if (!removed) throw notFound();
}

/** Submits the draft as a proposal (BR1.1 to BR1.4) and removes it in the same step. */
export async function submitDraft(
  db: Db,
  principal: Principal,
  input: {
    draftId: string;
    reason?: string;
    idempotencyKey: string;
    queue?: ProposeOptions['queue'];
  },
) {
  idOr404(input.draftId);
  return withOrganisation(db, principal.organisationId, async (trx) => {
    const draft = await getDraft(trx, principal.id, input.draftId);
    if (!draft) throw notFound();
    if (draft.proposalId) return revise(trx, draft, draft.proposalId);
    const base =
      draft.kind !== 'create' && draft.itemId
        ? await trx
            .selectFrom('items')
            .select('current_version_id')
            .where('item_id', '=', draft.itemId)
            .executeTakeFirst()
        : undefined;
    const proposal = await proposeInTransaction(
      trx,
      principal,
      {
        kind: draft.kind,
        ...(draft.itemId ? { itemId: draft.itemId } : {}),
        ...(base ? { baseVersionId: base.current_version_id } : {}),
        reason: input.reason ?? draft.reason ?? '',
        changes: draft.changes,
      },
      {
        idempotencyKey: input.idempotencyKey,
        channel: 'web',
        ...(input.queue ? { queue: input.queue } : {}),
      },
    );
    await deleteDraft(trx, principal.id, draft.draftId);
    return proposal;
  });

  /**
   * U19 (CC13): a draft with a proposalId revises that proposal. Not the caller's is 404; one no
   * longer revisable is 409. A refusal rolls the transaction back, so the draft stays.
   */
  async function revise(trx: OrgTransaction, draft: DraftRow, proposalId: string) {
    try {
      const proposal = await resubmitInTransaction(trx, principal, {
        proposalId,
        changes: draft.changes,
        ifMatch: undefined,
        ...(input.queue ? { queue: input.queue } : {}),
      });
      await deleteDraft(trx, principal.id, draft.draftId);
      return proposal;
    } catch (error) {
      if (!(error instanceof ProblemError)) throw error;
      if (error.code === 'forbidden') throw notFound();
      if (error.code === 'already-decided') throw new ProblemError('conflict');
      throw error;
    }
  }
}

/** U19 (CC13): a draft may name a proposal of this organisation to revise; checked on save. */
async function checkRevises(trx: OrgTransaction, input: DraftFields) {
  const id = input.proposalId;
  if (id === undefined || id === null) return;
  if (!isUuid(id) || !(await getProposal(trx, id)))
    throw new ProblemError('validation-failed', [
      { field: 'proposalId', message: 'No such proposal.' },
    ]);
}
