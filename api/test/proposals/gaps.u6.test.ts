import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ProblemError } from '../../src/domain/errors.ts';
import { getDraftFor } from '../../src/proposals/drafts.ts';
import { acceptGap, dismissGap, listGapsFor, raiseGap } from '../../src/proposals/gaps.ts';
import { u6Fixture, user, type U6Fixture } from './setup.ts';

/** Step 28: BR7.1 and BR7.2 (a gap is raised only on accept, goes to the nearest context's owners or the Approvers). */
describe('gap requests', () => {
  let f: U6Fixture;
  beforeAll(async () => {
    f = await u6Fixture();
  });
  afterAll(() => f.close());

  const refusal = async (p: Promise<unknown>) => {
    try {
      await p;
    } catch (e) {
      if (e instanceof ProblemError) return e;
      throw e;
    }
    throw new Error('expected a refusal');
  };

  it('BR7.1: the same Idempotency-Key returns the first gap; a Reader may raise one', async () => {
    const key = randomUUID();
    const reader = await f.person('Reader');
    const first = await raiseGap(f.db, reader, {
      question: 'Who owns refunds?',
      idempotencyKey: key,
    });
    const again = await raiseGap(f.db, reader, {
      question: 'Who owns refunds?',
      idempotencyKey: key,
    });
    expect(again.gapRequestId).toBe(first.gapRequestId);
    expect(first).toMatchObject({ status: 'open', raisedBy: reader.id });
    expect(
      (await refusal(raiseGap(f.db, reader, { question: ' ', idempotencyKey: randomUUID() }))).code,
    ).toBe('validation-failed');
  });

  it('BR7.2: it goes to the owners of the nearest context, or to Approvers and Admins when there is none', async () => {
    const ctxOwner = await f.person('Contributor');
    const outsider = await f.person('Contributor');
    const ctx = await f.item('acme', { type: 'context', owners: [user(ctxOwner.id)] });
    const raiser = f.contributor();
    const toContext = await raiseGap(f.db, raiser, {
      question: 'Context question',
      nearestContextId: ctx.itemId,
      idempotencyKey: randomUUID(),
    });
    const toPool = await raiseGap(f.db, raiser, {
      question: 'Pool question',
      idempotencyKey: randomUUID(),
    });
    const ids = async (who: Parameters<typeof listGapsFor>[1]) =>
      (await listGapsFor(f.db, who, {})).map((g) => g.gapRequestId);
    expect(await ids(ctxOwner)).toContain(toContext.gapRequestId);
    expect(await ids(ctxOwner)).not.toContain(toPool.gapRequestId);
    expect(await ids(await f.person('Approver'))).toEqual(
      expect.arrayContaining([toContext.gapRequestId, toPool.gapRequestId]),
    );
    expect(await ids(outsider)).toEqual([]);
    expect(await ids(raiser)).toEqual(
      expect.arrayContaining([toContext.gapRequestId, toPool.gapRequestId]),
    );
  });

  it('accepting opens a draft prefilled with the question and links it; dismissing needs a reason; each is final', async () => {
    const approver = await f.person('Approver');
    const g = await raiseGap(f.db, f.contributor(), {
      question: 'What is the refund window?',
      idempotencyKey: randomUUID(),
    });
    expect(
      (await refusal(acceptGap(f.db, f.contributor(), { gapRequestId: g.gapRequestId }))).code,
    ).toBe('not-found');
    const accepted = await acceptGap(f.db, approver, { gapRequestId: g.gapRequestId });
    expect(accepted.gap).toMatchObject({ status: 'accepted', draftId: accepted.draft.draftId });
    expect(accepted.draft.changes.title).toContain('What is the refund window?');
    expect(await getDraftFor(f.db, approver, accepted.draft.draftId)).toBeTruthy();
    expect(
      (await refusal(dismissGap(f.db, approver, { gapRequestId: g.gapRequestId, reason: 'late' })))
        .code,
    ).toBe('already-decided');

    const h = await raiseGap(f.db, f.contributor(), {
      question: 'Already known?',
      idempotencyKey: randomUUID(),
    });
    expect(
      (await refusal(dismissGap(f.db, approver, { gapRequestId: h.gapRequestId, reason: ' ' })))
        .code,
    ).toBe('reason-required');
    const dismissed = await dismissGap(f.db, approver, {
      gapRequestId: h.gapRequestId,
      reason: 'Documented in the handbook',
    });
    expect(dismissed).toMatchObject({
      status: 'dismissed',
      resolutionReason: 'Documented in the handbook',
    });
    expect((await refusal(acceptGap(f.db, approver, { gapRequestId: h.gapRequestId }))).code).toBe(
      'already-decided',
    );
  });
});
