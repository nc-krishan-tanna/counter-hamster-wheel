import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ProblemError } from '../../src/domain/errors.ts';
import {
  deleteDraftFor,
  getDraftFor,
  listDraftsFor,
  saveDraft,
  submitDraft,
  updateDraftFor,
} from '../../src/proposals/drafts.ts';
import { u6Fixture, user, type U6Fixture } from './setup.ts';

/** Step 28: BR1.7 (a draft is private to its creator and becomes a proposal only when submitted). */
describe('drafts', () => {
  let f: U6Fixture;
  const jobs: string[] = [];
  const queue = { enqueue: async (_t: unknown, type: string) => (jobs.push(type), 'j') };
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

  it("saves, lists, reads, changes and deletes the creator's own drafts; anyone else gets 404", async () => {
    const mine = f.contributor();
    const other = f.admin();
    const draft = await saveDraft(f.db, mine, { kind: 'create', changes: { title: 'Half done' } });
    expect(draft).toMatchObject({ kind: 'create', changes: { title: 'Half done' } });
    expect((await listDraftsFor(f.db, mine)).map((d) => d.draftId)).toContain(draft.draftId);
    expect((await listDraftsFor(f.db, other)).map((d) => d.draftId)).not.toContain(draft.draftId);
    for (const act of [
      () => getDraftFor(f.db, other, draft.draftId),
      () => updateDraftFor(f.db, other, draft.draftId, { kind: 'create', changes: {} }),
      () => deleteDraftFor(f.db, other, draft.draftId),
    ])
      expect((await refusal(act())).code).toBe('not-found');
    const edited = await updateDraftFor(f.db, mine, draft.draftId, {
      kind: 'create',
      changes: { title: 'Better' },
      reason: 'Why',
    });
    expect(edited).toMatchObject({ changes: { title: 'Better' }, reason: 'Why' });
    await deleteDraftFor(f.db, mine, draft.draftId);
    expect((await refusal(getDraftFor(f.db, mine, draft.draftId))).code).toBe('not-found');
  });

  it('saving needs no complete fields, but a Reader may not keep drafts', async () => {
    expect((await saveDraft(f.db, f.contributor(), { kind: 'change', changes: {} })).kind).toBe(
      'change',
    );
    expect(
      (await refusal(saveDraft(f.db, await f.person('Reader'), { kind: 'create', changes: {} })))
        .code,
    ).toBe('forbidden');
    expect(
      (await refusal(saveDraft(f.db, f.contributor(), { kind: 'nonsense' as never, changes: {} })))
        .code,
    ).toBe('validation-failed');
  });

  it('submitting runs the proposal checks, creates the proposal and removes the draft in one step', async () => {
    const owner = await f.person('Contributor');
    const item = await f.item('acme', { owners: [user(owner.id)] });
    const mine = f.contributor();
    const draft = await saveDraft(f.db, mine, {
      kind: 'change',
      itemId: item.itemId,
      changes: { title: 'From draft' },
    });
    // Without a reason the proposal checks refuse it, and the draft stays.
    expect(
      (
        await refusal(
          submitDraft(f.db, mine, { draftId: draft.draftId, idempotencyKey: randomUUID(), queue }),
        )
      ).code,
    ).toBe('validation-failed');
    expect(await getDraftFor(f.db, mine, draft.draftId)).toBeTruthy();
    jobs.length = 0;
    const key = randomUUID();
    const proposal = await submitDraft(f.db, mine, {
      draftId: draft.draftId,
      reason: 'Ready',
      idempotencyKey: key,
      queue,
    });
    expect(proposal).toMatchObject({
      status: 'open',
      kind: 'change',
      itemId: item.itemId,
      proposerId: mine.id,
    });
    expect(jobs).toEqual(['proposal.reassess']);
    expect((await refusal(getDraftFor(f.db, mine, draft.draftId))).code).toBe('not-found');
    // Someone else's draft cannot be submitted.
    const theirs = await saveDraft(f.db, mine, { kind: 'create', changes: { title: 'x' } });
    expect(
      (
        await refusal(
          submitDraft(f.db, f.admin(), {
            draftId: theirs.draftId,
            reason: 'r',
            idempotencyKey: randomUUID(),
            queue,
          }),
        )
      ).code,
    ).toBe('not-found');
  });
});
