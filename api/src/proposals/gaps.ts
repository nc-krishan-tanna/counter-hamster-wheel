/**
 * Gap requests (BR7.1, BR7.2): a person who accepted the assistant's offer raises one; it goes to
 * the owners of the nearest context, or to any Approver or Admin when there is none, and can be
 * accepted into a prefilled draft or dismissed with a reason.
 */
import type { Principal } from '../access/principal.ts';
import type { Db } from '../db/pool.ts';
import { withOrganisation, type OrgTransaction } from '../db/with-organisation.ts';
import { ProblemError, notFound } from '../domain/errors.ts';
import { isUuid } from '../domain/proposal-schema.ts';
import { KnowledgeGraphReader } from '../knowledge-graph/index.ts';
import { TEXT_LIMITS } from './constants.ts';
import {
  findGapByKey,
  getGap,
  insertDraft,
  insertGap,
  listGaps,
  resolveGap,
  type GapRow,
} from './repo.ts';

const isStaff = (p: Principal) => p.role === 'Approver' || p.role === 'Admin';

/** The owners (as people) of a gap's nearest context; empty when there is none. */
async function contextPeople(trx: OrgTransaction, gap: GapRow) {
  if (!gap.nearestContextId) return [];
  const owners = (await KnowledgeGraphReader.currentOwners(trx, [gap.nearestContextId])).get(
    gap.nearestContextId,
  );
  return KnowledgeGraphReader.expandToPeople(trx, owners ?? []);
}

/** BR7.2: Approvers and Admins, the owners of the nearest context, and the person who raised it. */
async function canSee(trx: OrgTransaction, principal: Principal, gap: GapRow) {
  return (
    gap.raisedBy === principal.id ||
    isStaff(principal) ||
    (await contextPeople(trx, gap)).includes(principal.id)
  );
}
async function canAct(trx: OrgTransaction, principal: Principal, gap: GapRow) {
  return isStaff(principal) || (await contextPeople(trx, gap)).includes(principal.id);
}

export async function raiseGap(
  db: Db,
  principal: Principal,
  input: { question: string; nearestContextId?: string; idempotencyKey: string },
) {
  if (principal.kind !== 'user') throw new ProblemError('forbidden');
  const question = (input.question ?? '').trim();
  if (!question || question.length > TEXT_LIMITS.question)
    throw new ProblemError('validation-failed', [
      {
        field: 'question',
        message: `Give the question, up to ${TEXT_LIMITS.question} characters.`,
      },
    ]);
  return withOrganisation(db, principal.organisationId, async (trx) => {
    const replay = await findGapByKey(trx, principal.id, input.idempotencyKey);
    if (replay) return replay;
    let nearestContextId: string | null = null;
    if (input.nearestContextId) {
      const ctx = isUuid(input.nearestContextId)
        ? await trx
            .selectFrom('items')
            .select('type')
            .where('item_id', '=', input.nearestContextId)
            .executeTakeFirst()
        : undefined;
      if (ctx?.type !== 'context')
        throw new ProblemError('validation-failed', [
          { field: 'nearestContextId', message: 'Must be a context of this organisation.' },
        ]);
      nearestContextId = input.nearestContextId;
    }
    const created = await insertGap(trx, {
      raisedBy: principal.id,
      question,
      nearestContextId,
      idempotencyKey: input.idempotencyKey,
    });
    // A concurrent twin with the same key won the insert: return its row.
    const winner = created ?? (await findGapByKey(trx, principal.id, input.idempotencyKey));
    if (!winner) throw new ProblemError('conflict');
    return winner;
  });
}

export async function listGapsFor(
  db: Db,
  principal: Principal,
  options: { status?: GapRow['status']; limit?: number },
) {
  return withOrganisation(db, principal.organisationId, async (trx) => {
    const all = await listGaps(trx, options.status, 500);
    const visible: GapRow[] = [];
    for (const gap of all) if (await canSee(trx, principal, gap)) visible.push(gap);
    return visible.slice(0, options.limit ?? 50);
  });
}

async function openGap(trx: OrgTransaction, principal: Principal, gapRequestId: string) {
  if (!isUuid(gapRequestId)) throw notFound();
  const gap = await getGap(trx, gapRequestId, true);
  // Someone who may not act on it does not learn that it exists.
  if (!gap || !(await canAct(trx, principal, gap))) throw notFound();
  if (gap.status !== 'open') throw new ProblemError('already-decided');
  return gap;
}

/** BR7.2: opens a draft prefilled with the question for the person who accepts, and links it. */
export async function acceptGap(db: Db, principal: Principal, input: { gapRequestId: string }) {
  return withOrganisation(db, principal.organisationId, async (trx) => {
    const gap = await openGap(trx, principal, input.gapRequestId);
    const draft = await insertDraft(trx, principal.id, {
      kind: 'create',
      changes: { title: gap.question.slice(0, 200) },
      reason: null,
    });
    await resolveGap(trx, gap.gapRequestId, {
      status: 'accepted',
      by: principal.id,
      draftId: draft.draftId,
    });
    return { gap: { ...gap, status: 'accepted' as const, draftId: draft.draftId }, draft };
  });
}

export async function dismissGap(
  db: Db,
  principal: Principal,
  input: { gapRequestId: string; reason: string },
) {
  return withOrganisation(db, principal.organisationId, async (trx) => {
    const gap = await openGap(trx, principal, input.gapRequestId);
    const reason = (input.reason ?? '').trim();
    if (!reason) throw new ProblemError('reason-required');
    await resolveGap(trx, gap.gapRequestId, { status: 'dismissed', by: principal.id, reason });
    return { ...gap, status: 'dismissed' as const, resolutionReason: reason };
  });
}
