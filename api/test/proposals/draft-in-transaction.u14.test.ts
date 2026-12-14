import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withOrganisation } from '../../src/db/with-organisation.ts';
import { ProblemError } from '../../src/domain/errors.ts';
import {
  createDraftInTransaction,
  discardDraftsInTransaction,
  listDraftsFor,
  saveDraft,
  submitDraft,
} from '../../src/proposals/drafts.ts';
import { u6Fixture, user, type U6Fixture } from './setup.ts';

/**
 * U14 plan Step 3 (C7 additive): U6's draft create inside a caller's transaction, and the discard
 * of a list of drafts the conversation expiry uses. `saveDraft` behaves as before.
 */
describe('drafts inside a caller transaction (U14)', () => {
  let f: U6Fixture;
  beforeAll(async () => {
    f = await u6Fixture();
  });
  afterAll(() => f.close());

  const ids = async () => (await listDraftsFor(f.db, f.contributor())).map((d) => d.draftId);

  it("a draft created in the caller's transaction rolls back with it", async () => {
    const mine = f.contributor();
    let made = '';
    await expect(
      withOrganisation(f.db, mine.organisationId, async (trx) => {
        made = (await createDraftInTransaction(trx, mine, { kind: 'create', changes: {} })).draftId;
        throw new Error('later step failed');
      }),
    ).rejects.toThrow('later step failed');
    expect(made).not.toBe('');
    expect(await ids()).not.toContain(made);
  });

  it('a committed one is the person’s own draft; a Reader is refused as before', async () => {
    const mine = f.contributor();
    const draft = await withOrganisation(f.db, mine.organisationId, (trx) =>
      createDraftInTransaction(trx, mine, { kind: 'create', changes: { title: 'From Ask' } }),
    );
    expect(await ids()).toContain(draft.draftId);
    const reader = await f.person('Reader');
    await expect(
      withOrganisation(f.db, reader.organisationId, (trx) =>
        createDraftInTransaction(trx, reader, { kind: 'create', changes: {} }),
      ),
    ).rejects.toBeInstanceOf(ProblemError);
  });

  it('discarding a list skips ids already gone or submitted, and removes the rest', async () => {
    const mine = f.contributor();
    const owner = await f.person('Contributor');
    const item = await f.item('acme', { owners: [user(owner.id)] });
    const kept = await saveDraft(f.db, mine, { kind: 'create', changes: { title: 'Kept' } });
    const gone = await saveDraft(f.db, mine, { kind: 'create', changes: { title: 'Gone' } });
    const submitted = await saveDraft(f.db, mine, {
      kind: 'change',
      itemId: item.itemId,
      changes: { title: 'Submitted' },
      reason: 'Because',
    });
    await submitDraft(f.db, mine, { draftId: submitted.draftId, idempotencyKey: randomUUID() });
    const discarded = await withOrganisation(f.db, mine.organisationId, (trx) =>
      discardDraftsInTransaction(trx, [gone.draftId, submitted.draftId, randomUUID()]),
    );
    expect(discarded).toBe(1);
    const left = await ids();
    expect(left).toContain(kept.draftId);
    expect(left).not.toContain(gone.draftId);
    // The submitted draft's proposal is untouched.
    const { rows } = await f.su(
      `SELECT count(*)::int AS n FROM proposals WHERE reason = 'Because'`,
    );
    expect(rows[0]!.n).toBe(1);
  });

  it("discarding never reaches another organisation's draft", async () => {
    const theirs = await saveDraft(f.db, f.contributor('globex'), {
      kind: 'create',
      changes: {},
    });
    const n = await withOrganisation(f.db, f.orgId('acme'), (trx) =>
      discardDraftsInTransaction(trx, [theirs.draftId]),
    );
    expect(n).toBe(0);
    expect((await listDraftsFor(f.db, f.contributor('globex'))).map((d) => d.draftId)).toContain(
      theirs.draftId,
    );
  });
});
