import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Principal } from '../../src/access/principal.ts';
import { withOrganisation } from '../../src/db/with-organisation.ts';
import { decide } from '../../src/domain/decide.ts';
import { etagOf } from '../../src/domain/etag.ts';
import { ProblemError } from '../../src/domain/errors.ts';
import { getProposal } from '../../src/repo/proposals.ts';
import { u6Fixture, user, type U6Fixture } from './setup.ts';

/** Step 20: BR2.5 (an Admin override, with a reason, flagged on the approval and the version). */
describe('Admin override', () => {
  let f: U6Fixture;
  beforeAll(async () => {
    f = await u6Fixture();
  });
  afterAll(() => f.close());

  const fresh = (id: string) =>
    withOrganisation(f.db, f.orgId('acme'), async (trx) => (await getProposal(trx, id))!);
  const act = async (who: Principal, id: string, over: object) =>
    decide(f.db, who, {
      proposalId: id,
      ifMatch: etagOf(await fresh(id)),
      outcome: 'approve',
      ...over,
    });
  const refusal = async (p: Promise<unknown>) => {
    try {
      await p;
    } catch (e) {
      if (e instanceof ProblemError) return e;
      throw e;
    }
    throw new Error('expected a refusal');
  };
  const setup = async () => {
    const a = await f.person('Contributor');
    const b = await f.person('Contributor');
    const item = await f.item('acme', { owners: [user(a.id), user(b.id)], title: 'Before' });
    return { a, b, item, p: await f.raise(f.contributor(), item, { title: 'After' }) };
  };

  it('an Admin who is no party approves for everyone, with a reason; the approval and version are flagged', async () => {
    const { a, b, item, p } = await setup();
    expect((await refusal(act(f.admin(), p.proposalId, {}))).code).toBe('reason-required');
    const done = await act(f.admin(), p.proposalId, { comment: 'Owners are away' });
    expect(done.proposal.status).toBe('approved');
    expect(done.decision).toMatchObject({ outcome: 'approved' });
    const d = (
      await f.su(
        `SELECT capacity, is_override, on_behalf_of FROM decisions WHERE proposal_id = $1`,
        [p.proposalId],
      )
    ).rows[0]!;
    expect(d).toMatchObject({ capacity: 'admin', is_override: true });
    expect([...(d.on_behalf_of as string[])].sort()).toEqual([a.id, b.id].sort());
    const a1 = (
      await f.su(`SELECT is_override, override_reason FROM approvals WHERE proposal_id = $1`, [
        p.proposalId,
      ])
    ).rows[0]!;
    expect(a1).toMatchObject({ is_override: true, override_reason: 'Owners are away' });
    expect(
      (
        await f.su(`SELECT flags FROM item_versions WHERE item_id = $1 AND version_number = 2`, [
          item.itemId,
        ])
      ).rows[0]!.flags,
    ).toEqual(['admin-override']);
  });

  it('only an Admin may override; an owner who is also Admin approves normally unless they ask', async () => {
    const { a, p } = await setup();
    const approver = await f.person('Approver');
    expect(
      (await refusal(act(approver, p.proposalId, { override: true, comment: 'x' }))).code,
    ).toBe('not-an-approver');
    expect((await refusal(act(a, p.proposalId, { override: true, comment: 'x' }))).code).toBe(
      'not-an-approver',
    );
  });

  it('an Admin who is one of the owners and does not ask approves as an ordinary owner', async () => {
    const admin = f.admin();
    const b = await f.person('Contributor');
    const item = await f.item('acme', { owners: [user(admin.id), user(b.id)] });
    const p = await f.raise(f.contributor(), item);
    const first = await act(admin, p.proposalId, {});
    expect(first.decision.outcome).toBe('pending');
    expect(first.remaining).toHaveLength(1);
    // An override is a separate row, so the Admin's earlier party approval does not block it.
    const done = await act(admin, p.proposalId, { override: true, comment: 'Skip b' });
    expect(done.proposal.status).toBe('approved');
  });
});
