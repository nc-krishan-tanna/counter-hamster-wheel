import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Principal } from '../../src/access/principal.ts';
import { withOrganisation } from '../../src/db/with-organisation.ts';
import { decide } from '../../src/domain/decide.ts';
import { etagOf } from '../../src/domain/etag.ts';
import { ProblemError } from '../../src/domain/errors.ts';
import { getSettings, saveSettings } from '../../src/proposals/settings.ts';
import { addSupport, supportSummary, thresholdOf } from '../../src/proposals/support.ts';
import { withdraw } from '../../src/proposals/withdraw.ts';
import { getProposal } from '../../src/repo/proposals.ts';
import { u6Fixture, user, type U6Fixture } from './setup.ts';

/** Step 26: BR8.1 to BR8.5 (supporters, weights, threshold, one re-assess request). */
describe('support and the re-assess loop', () => {
  let f: U6Fixture;
  beforeAll(async () => {
    f = await u6Fixture();
    await saveSettings(f.db, f.admin(), { supporterCount: 2, activePeoplePercent: 100 });
  });
  afterAll(() => f.close());

  const fresh = (id: string) =>
    withOrganisation(f.db, f.orgId('acme'), async (trx) => (await getProposal(trx, id))!);
  const refusal = async (p: Promise<unknown>) => {
    try {
      await p;
    } catch (e) {
      if (e instanceof ProblemError) return e;
      throw e;
    }
    throw new Error('expected a refusal');
  };
  const link = async (proposalId: string) =>
    (
      await f.su(
        `SELECT reassess_proposal_id FROM reassessment_links WHERE original_proposal_id = $1`,
        [proposalId],
      )
    ).rows;
  /** An item under a context that alone approves, a proposal on it, and the people around. */
  const held = async () => {
    const ctxOwner = await f.person('Contributor');
    const itemOwner = await f.person('Contributor');
    const { ctx, item } = await f.inContext('context-owners-only', user(ctxOwner.id), [
      user(itemOwner.id),
    ]);
    const p = await f.raise(f.contributor(), item, { title: 'Held back' });
    return { ctx, ctxOwner, itemOwner, item, p };
  };

  it('BR8.1, BR8.2: one support each, weighted by the role kept; a second is a conflict', async () => {
    const { p } = await held();
    const admin = f.admin();
    const reader = await f.person('Reader');
    await addSupport(f.db, reader, { proposalId: p.proposalId, comment: 'Useful' });
    expect((await refusal(addSupport(f.db, reader, { proposalId: p.proposalId }))).code).toBe(
      'conflict',
    );
    await f.su(`UPDATE "user" SET role = 'Contributor' WHERE id = $1`, [reader.id]);
    const summary = await withOrganisation(f.db, f.orgId('acme'), async (trx) =>
      supportSummary(trx, p.proposalId),
    );
    expect(summary.count).toBe(1);
    expect(summary.score).toBe(1); // the role kept at the time, not the current one
    await addSupport(f.db, admin, { proposalId: p.proposalId });
    const two = await withOrganisation(f.db, f.orgId('acme'), async (trx) =>
      supportSummary(trx, p.proposalId),
    );
    expect(two).toMatchObject({ count: 2, score: 4, byRole: { reader: 1, admin: 1 } });
  });

  it('BR2.10: support is refused once approved or withdrawn, and taken on a rejected proposal', async () => {
    const a = await held();
    const b = await held();
    const c = await held();
    const person = await f.person('Contributor');
    await decide(f.db, a.ctxOwner, {
      proposalId: a.p.proposalId,
      outcome: 'approve',
      ifMatch: etagOf(await fresh(a.p.proposalId)),
    });
    expect((await refusal(addSupport(f.db, person, { proposalId: a.p.proposalId }))).code).toBe(
      'already-decided',
    );
    await withdraw(f.db, f.contributor(), { proposalId: b.p.proposalId });
    expect((await refusal(addSupport(f.db, person, { proposalId: b.p.proposalId }))).code).toBe(
      'already-decided',
    );
    await decide(f.db, c.ctxOwner, {
      proposalId: c.p.proposalId,
      outcome: 'reject',
      comment: 'No',
      ifMatch: etagOf(await fresh(c.p.proposalId)),
    });
    expect((await addSupport(f.db, person, { proposalId: c.p.proposalId })).count).toBe(1);
  });

  it('BR8.4: the threshold is the smaller of the count and the percentage of active people, at least 1', async () => {
    const people = (
      await f.su(
        `SELECT count(*)::int AS n FROM "user" WHERE organisation_id = $1 AND status = 'active'`,
        [f.orgId('acme')],
      )
    ).rows[0]!.n as number;
    expect(thresholdOf({ supporterCount: 5, activePeoplePercent: 10 }, people)).toBe(
      Math.max(1, Math.min(5, Math.ceil(people / 10))),
    );
    expect(thresholdOf({ supporterCount: 5, activePeoplePercent: 10 }, 1)).toBe(1);
    expect(thresholdOf({ supporterCount: 3, activePeoplePercent: 100 }, 50)).toBe(3);
    expect(thresholdOf({ supporterCount: 9, activePeoplePercent: 10 }, 0)).toBe(1);
  });

  it('BR8.3, BR8.5: a held-back proposal reaching the threshold raises one re-assess request to the context owners', async () => {
    const { ctx, ctxOwner, p } = await held();
    await addSupport(f.db, await f.person('Contributor'), {
      proposalId: p.proposalId,
      comment: 'We need this',
    });
    expect(await link(p.proposalId)).toEqual([]);
    const second = await addSupport(f.db, await f.person('Contributor'), {
      proposalId: p.proposalId,
    });
    expect(second.reassessProposalId).toBeTruthy();
    await addSupport(f.db, await f.person('Contributor'), { proposalId: p.proposalId });
    const links = await link(p.proposalId);
    expect(links).toHaveLength(1);
    const r = await fresh(links[0]!.reassess_proposal_id as string);
    expect(r).toMatchObject({
      kind: 'reassess',
      itemId: ctx.itemId,
      origin: 'system',
      proposerKind: 'system',
      status: 'open',
    });
    expect(r.changes).toMatchObject({ originalProposalId: p.proposalId });
    // Its one party is the context's owners; approving applies no version and the original is untouched.
    expect(
      (
        await refusal(
          decide(f.db, await f.person('Contributor'), {
            proposalId: r.proposalId,
            outcome: 'approve',
            ifMatch: etagOf(r),
          }),
        )
      ).code,
    ).toBe('not-an-approver');
    const done = await decide(f.db, ctxOwner, {
      proposalId: r.proposalId,
      outcome: 'approve',
      ifMatch: etagOf(r),
    });
    expect(done.proposal.status).toBe('approved');
    expect(done.versionId).toBeUndefined();
    expect(
      (await f.su(`SELECT count(*)::int AS n FROM item_versions WHERE item_id = $1`, [ctx.itemId]))
        .rows[0]!.n,
    ).toBe(1);
    expect((await fresh(p.proposalId)).status).toBe('open');
  });

  it('BR8.3: a proposal rejected by a context owner counts; one rejected by an item owner does not', async () => {
    const byContext = await held();
    await decide(f.db, byContext.ctxOwner, {
      proposalId: byContext.p.proposalId,
      outcome: 'reject',
      comment: 'Context says no',
      ifMatch: etagOf(await fresh(byContext.p.proposalId)),
    });
    expect(
      (
        await f.su(`SELECT capacity FROM decisions WHERE proposal_id = $1`, [
          byContext.p.proposalId,
        ])
      ).rows[0]!.capacity,
    ).toBe('context-owner');
    await addSupport(f.db, await f.person('Contributor'), { proposalId: byContext.p.proposalId });
    await addSupport(f.db, await f.person('Contributor'), { proposalId: byContext.p.proposalId });
    expect(await link(byContext.p.proposalId)).toHaveLength(1);

    const owner = await f.person('Contributor');
    const plain = await f.item('acme', { owners: [user(owner.id)] });
    const q = await f.raise(f.contributor(), plain);
    await decide(f.db, owner, {
      proposalId: q.proposalId,
      outcome: 'reject',
      comment: 'No',
      ifMatch: etagOf(await fresh(q.proposalId)),
    });
    await addSupport(f.db, await f.person('Contributor'), { proposalId: q.proposalId });
    await addSupport(f.db, await f.person('Contributor'), { proposalId: q.proposalId });
    expect(await link(q.proposalId)).toEqual([]);
  });

  it('two supports at once raise one request', async () => {
    const { p } = await held();
    await addSupport(f.db, await f.person('Contributor'), { proposalId: p.proposalId });
    const [x, y] = [await f.person('Contributor'), await f.person('Contributor')];
    await Promise.all([
      addSupport(f.db, x, { proposalId: p.proposalId }),
      addSupport(f.db, y, { proposalId: p.proposalId }),
    ]);
    expect(await link(p.proposalId)).toHaveLength(1);
  });

  it('BR8.4: only an Admin reads or saves the settings, and bad numbers name the field', async () => {
    const contributor: Principal = f.contributor();
    expect((await refusal(getSettings(f.db, contributor))).code).toBe('forbidden');
    expect(
      (
        await refusal(
          saveSettings(f.db, contributor, { supporterCount: 2, activePeoplePercent: 10 }),
        )
      ).code,
    ).toBe('forbidden');
    const bad = await refusal(
      saveSettings(f.db, f.admin(), { supporterCount: 0, activePeoplePercent: 101 }),
    );
    expect(bad.code).toBe('validation-failed');
    expect(bad.errors.map((e) => e.field).sort()).toEqual([
      'activePeoplePercent',
      'supporterCount',
    ]);
    expect(await getSettings(f.db, f.admin())).toEqual({
      supporterCount: 2,
      activePeoplePercent: 100,
    });
  });
});
