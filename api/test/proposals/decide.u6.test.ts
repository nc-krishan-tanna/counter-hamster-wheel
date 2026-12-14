import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Principal } from '../../src/access/principal.ts';
import { withOrganisation } from '../../src/db/with-organisation.ts';
import { decide, type DecisionInput } from '../../src/domain/decide.ts';
import { etagOf } from '../../src/domain/etag.ts';
import { ProblemError } from '../../src/domain/errors.ts';
import { resubmit } from '../../src/proposals/resubmit.ts';
import { getProposal } from '../../src/repo/proposals.ts';
import { group, u6Fixture, user, type U6Fixture } from './setup.ts';

/** Step 17: AC2.4.x to AC2.6.x and AC2.8.x with BR2.1 to BR2.4, BR2.6, BR2.9, BR3.2. */
describe('deciding a proposal with several required owners', () => {
  let f: U6Fixture;
  beforeAll(async () => {
    f = await u6Fixture();
  });
  afterAll(() => f.close());

  const fresh = (proposalId: string) =>
    withOrganisation(f.db, f.orgId('acme'), async (trx) => (await getProposal(trx, proposalId))!);
  const act = async (who: Principal, proposalId: string, over: Partial<DecisionInput> = {}) =>
    decide(f.db, who, {
      proposalId,
      outcome: 'approve',
      ifMatch: etagOf(await fresh(proposalId)),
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
  const twoOwners = async () => {
    const a = await f.person('Contributor');
    const b = await f.person('Contributor');
    const item = await f.item('acme', { owners: [user(a.id), user(b.id)], title: 'Before' });
    const p = await f.raise(f.contributor(), item, { title: 'After' });
    return { a, b, item, p };
  };
  const titles = async (itemId: string) =>
    (
      await f.su(`SELECT title FROM item_versions WHERE item_id = $1 ORDER BY version_number`, [
        itemId,
      ])
    ).rows.map((r) => r.title);

  it('AC2.4.1: one of two required owners approving leaves it open and lists who is left', async () => {
    const { a, b, item, p } = await twoOwners();
    const result = await act(a, p.proposalId);
    expect(result.proposal.status).toBe('open');
    expect(result.decision.outcome).toBe('pending');
    expect(result.remaining).toEqual([{ itemId: item.itemId, ownerKind: 'user', ownerRef: b.id }]);
    expect(await titles(item.itemId)).toEqual(['Before']);
    expect(
      (
        await f.su(`SELECT count(*)::int AS n FROM decisions WHERE proposal_id = $1`, [
          p.proposalId,
        ])
      ).rows[0]!.n,
    ).toBe(0);
  });

  it('the last approval applies the change, writes the decision, keeps the others in the history and marks siblings out of date', async () => {
    const { a, b, item, p } = await twoOwners();
    const sibling = await f.raise(f.contributor(), item, { title: 'Competing' });
    await act(a, p.proposalId);
    const last = await act(b, p.proposalId);
    expect(last.proposal.status).toBe('approved');
    expect(last.decision).toMatchObject({ outcome: 'approved', isSelfApproval: false });
    expect(await titles(item.itemId)).toEqual(['Before', 'After']);
    const version = (
      await f.su(
        `SELECT approved_by FROM item_versions WHERE item_id = $1 AND version_number = 2`,
        [item.itemId],
      )
    ).rows[0]!;
    expect(version.approved_by).toBe(b.id);
    const approvals = (
      await f.su(`SELECT approver_id FROM approvals WHERE proposal_id = $1 ORDER BY approved_at`, [
        p.proposalId,
      ])
    ).rows;
    expect(approvals.map((r) => r.approver_id)).toEqual([a.id, b.id]);
    expect((await fresh(sibling.proposalId)).status).toBe('out-of-date');
  });

  it('AC2.5.2: a rejection needs a reason; with one it ends the proposal', async () => {
    const { a, item, p } = await twoOwners();
    expect((await refusal(act(a, p.proposalId, { outcome: 'reject' }))).code).toBe(
      'reason-required',
    );
    const done = await act(a, p.proposalId, { outcome: 'reject', comment: 'Not now' });
    expect(done.proposal.status).toBe('rejected');
    expect(done.decision).toMatchObject({ outcome: 'rejected', comment: 'Not now' });
    expect(await titles(item.itemId)).toEqual(['Before']);
  });

  it('AC2.4.3: a person who is not a party gets 403, and a service account never decides', async () => {
    const { p } = await twoOwners();
    const outsider = await f.person('Contributor');
    expect((await refusal(act(outsider, p.proposalId))).code).toBe('not-an-approver');
    expect((await refusal(act(f.agent(), p.proposalId))).code).toBe('not-an-approver');
  });

  it('AC2.6.x: a self-approval is flagged on that approval only, and the version says so', async () => {
    const a = await f.person('Contributor');
    const b = await f.person('Contributor');
    const item = await f.item('acme', { owners: [user(a.id), user(b.id)] });
    const p = await f.raise(a, item, { title: 'Mine' });
    await act(a, p.proposalId);
    await act(b, p.proposalId);
    const rows = (
      await f.su(`SELECT approver_id, is_self_approval FROM approvals WHERE proposal_id = $1`, [
        p.proposalId,
      ])
    ).rows;
    expect(rows.find((r) => r.approver_id === a.id)?.is_self_approval).toBe(true);
    expect(rows.find((r) => r.approver_id === b.id)?.is_self_approval).toBe(false);
    const v = (
      await f.su(`SELECT flags FROM item_versions WHERE item_id = $1 AND version_number = 2`, [
        item.itemId,
      ])
    ).rows[0]!;
    expect(v.flags).toEqual(['self-approved']);
  });

  it('BR2.9: the ETag carries revision and approvals; a stale one is 412 and a second decision is refused', async () => {
    const { a, b, p } = await twoOwners();
    const before = etagOf(await fresh(p.proposalId));
    expect(before).toBe(`"${p.proposalId}:open"`);
    await act(a, p.proposalId);
    const after = etagOf(await fresh(p.proposalId));
    expect(after).toBe(`"${p.proposalId}:open:1:1"`);
    expect(
      (
        await refusal(
          decide(f.db, b, { proposalId: p.proposalId, outcome: 'approve', ifMatch: before }),
        )
      ).code,
    ).toBe('precondition-failed');
    await act(b, p.proposalId);
    expect((await refusal(act(b, p.proposalId))).code).toBe('already-decided');
  });

  it('AC2.8.3: an out-of-date proposal is approved only with winningVersionId equal to the current version', async () => {
    const a = await f.person('Contributor');
    const item = await f.item('acme', { owners: [user(a.id)], title: 'Old' });
    const p = await f.raise(f.contributor(), item, { content: 'Replacement text' });
    const moved = await f.version('acme', item, { owners: [user(a.id)], title: 'Moved on' });
    await f.su(`UPDATE proposals SET status = 'out-of-date' WHERE proposal_id = $1`, [
      p.proposalId,
    ]);
    expect((await refusal(act(a, p.proposalId))).code).toBe('proposal-out-of-date');
    expect((await refusal(act(a, p.proposalId, { winningVersionId: item.versionId }))).code).toBe(
      'proposal-out-of-date',
    );
    const done = await act(a, p.proposalId, { winningVersionId: moved.versionId });
    expect(done.proposal.status).toBe('approved');
    expect(await titles(item.itemId)).toEqual(['Old', 'Moved on', 'Moved on']);
  });

  it('a group counts once: any member approves for it, and a person who is two parties approves both in one decision', async () => {
    const a = await f.person('Contributor');
    const b = await f.person('Contributor');
    const g = await f.makeGroup([a]);
    const item = await f.item('acme', { owners: [user(a.id), group(g), user(b.id)] });
    const p = await f.raise(f.contributor(), item);
    const one = await act(a, p.proposalId);
    expect(one.remaining).toEqual([{ itemId: item.itemId, ownerKind: 'user', ownerRef: b.id }]);
    const approvals = (
      await f.su(`SELECT count(*)::int AS n FROM approvals WHERE proposal_id = $1`, [p.proposalId])
    ).rows[0]!;
    expect(approvals.n).toBe(1);
    expect((await act(b, p.proposalId)).proposal.status).toBe('approved');
  });

  it('BR2.7: in changes-requested only the proposer acts; approve, reject, override and a second change request are refused and nothing is applied', async () => {
    const { a, b, item, p } = await twoOwners();
    await act(a, p.proposalId, { outcome: 'request-changes', comment: 'Rename it' });
    expect((await fresh(p.proposalId)).status).toBe('changes-requested');
    const attempts: [Principal, Partial<DecisionInput>][] = [
      [b, {}],
      [b, { outcome: 'reject', comment: 'No' }],
      [f.admin(), { override: true, comment: 'Urgent' }],
      [b, { outcome: 'request-changes', comment: 'Again' }],
    ];
    for (const [who, over] of attempts)
      expect((await refusal(act(who, p.proposalId, over))).code).toBe('conflict');
    expect(await titles(item.itemId)).toEqual(['Before']);
    expect((await fresh(p.proposalId)).status).toBe('changes-requested');
    expect(
      (
        await f.su(`SELECT count(*)::int AS n FROM approvals WHERE proposal_id = $1`, [
          p.proposalId,
        ])
      ).rows[0]!.n,
    ).toBe(0);
    // The proposer resubmits; the proposal is open again and can be decided.
    await resubmit(f.db, f.contributor(), {
      proposalId: p.proposalId,
      changes: { title: 'After 2' },
      ifMatch: etagOf(await fresh(p.proposalId)),
    });
    expect((await fresh(p.proposalId)).status).toBe('open');
    await act(a, p.proposalId);
    expect((await act(b, p.proposalId)).proposal.status).toBe('approved');
  });

  it('an Admin who approved as a party can still override later, as a separate row', async () => {
    const admin = f.admin();
    const b = await f.person('Contributor');
    const item = await f.item('acme', { owners: [user(admin.id), user(b.id)], title: 'Before' });
    const p = await f.raise(f.contributor(), item, { title: 'After' });
    await act(admin, p.proposalId);
    const done = await act(admin, p.proposalId, { override: true, comment: 'b is away' });
    expect(done.proposal.status).toBe('approved');
    const rows = (
      await f.su(
        `SELECT is_override FROM approvals WHERE proposal_id = $1 AND approver_id = $2 ORDER BY approved_at`,
        [p.proposalId, admin.id],
      )
    ).rows;
    expect(rows.map((r) => r.is_override)).toEqual([false, true]);
    expect(await titles(item.itemId)).toEqual(['Before', 'After']);
  });

  it('an item nobody owns under no context is decided by an Approver, not a Contributor', async () => {
    const gone = await f.person('Contributor');
    const item = await f.item('acme', { owners: [user(gone.id)] });
    await f.su(`UPDATE "user" SET status = 'deactivated' WHERE id = $1`, [gone.id]);
    const next = await f.person('Contributor');
    // U3 (BR5.0): an item with no active owner can only change by naming new ones.
    const p = await f.raise(f.contributor(), item, { owners: [user(next.id)] });
    const contributor = await f.person('Contributor');
    expect((await refusal(act(contributor, p.proposalId))).code).toBe('not-an-approver');
    const approver = await f.person('Approver');
    expect((await act(approver, p.proposalId)).proposal.status).toBe('approved');
  });
});
