import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Principal } from '../../src/access/principal.ts';
import { withOrganisation } from '../../src/db/with-organisation.ts';
import { decide } from '../../src/domain/decide.ts';
import { etagOf } from '../../src/domain/etag.ts';
import { ProblemError } from '../../src/domain/errors.ts';
import { resubmit } from '../../src/proposals/resubmit.ts';
import { withdraw } from '../../src/proposals/withdraw.ts';
import { listParties } from '../../src/proposals/repo.ts';
import { getProposal } from '../../src/repo/proposals.ts';
import { u6Fixture, user, type U6Fixture } from './setup.ts';

/** Step 20: BR2.7 (request changes, resubmit, rebase), BR2.8 and BR2.11 (withdraw). */
describe('request changes, resubmit and withdraw', () => {
  let f: U6Fixture;
  const jobs: string[] = [];
  const queue = {
    enqueue: async (_t: unknown, type: string, _p: object, o?: { idempotencyKey?: string }) => {
      jobs.push(`${type}:${o?.idempotencyKey}`);
      return 'j';
    },
  };
  beforeAll(async () => {
    f = await u6Fixture();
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
  const setup = async () => {
    const a = await f.person('Contributor');
    const b = await f.person('Contributor');
    const proposer = await f.person('Contributor');
    const item = await f.item('acme', { owners: [user(a.id), user(b.id)], title: 'Before' });
    const p = await f.raise(proposer, item, { title: 'First try' });
    return { a, b, proposer, item, p };
  };
  const decideAs = async (who: Principal, id: string, over: object) =>
    decide(f.db, who, {
      proposalId: id,
      ifMatch: etagOf(await fresh(id)),
      outcome: 'approve',
      ...over,
    });
  const requestChanges = (who: Principal, id: string) =>
    decideAs(who, id, { outcome: 'request-changes', comment: 'Rename it' });
  const submitAs = async (who: Principal, id: string, changes: object, ifMatch?: string) =>
    resubmit(f.db, who, {
      proposalId: id,
      changes,
      ifMatch: ifMatch ?? etagOf(await fresh(id)),
      queue,
    });

  it('request changes keeps the proposal alive; only the proposer may resubmit, with a new revision, cleared approvals and new parties', async () => {
    const { a, b, proposer, item, p } = await setup();
    await decideAs(a, p.proposalId, {});
    const asked = await requestChanges(b, p.proposalId);
    expect(asked.proposal.status).toBe('changes-requested');
    expect(asked.decision.outcome).toBe('changes-requested');

    expect((await refusal(submitAs(a, p.proposalId, { title: 'Not mine' }))).code).toBe(
      'forbidden',
    );

    jobs.length = 0;
    const next = await submitAs(proposer, p.proposalId, { title: 'Second try' });
    expect(next).toMatchObject({
      status: 'open',
      revision: 2,
      approvalCount: 0,
      assessment: null,
      changes: { title: 'Second try' },
    });
    expect(jobs).toEqual([`proposal.reassess:${p.proposalId}:2`]);
    expect(await f.inOrg('acme', (trx) => listParties(trx, p.proposalId, 2))).toHaveLength(2);
    // The change request stays in the history, and a full round of approvals still works.
    expect(
      (
        await f.su(`SELECT count(*)::int AS n FROM change_requests WHERE proposal_id = $1`, [
          p.proposalId,
        ])
      ).rows[0]!.n,
    ).toBe(1);
    await decideAs(a, p.proposalId, {});
    expect((await decideAs(b, p.proposalId, {})).proposal.status).toBe('approved');
    expect(
      (
        await f.su(
          `SELECT title FROM item_versions WHERE item_id = $1 ORDER BY version_number DESC LIMIT 1`,
          [item.itemId],
        )
      ).rows[0]!.title,
    ).toBe('Second try');
  });

  it('refuses a resubmit of an open proposal, a stale ETag and a bad change; a decided one is final', async () => {
    const { b, proposer, p } = await setup();
    const open = etagOf(await fresh(p.proposalId));
    expect((await refusal(submitAs(proposer, p.proposalId, { title: 'x' }))).code).toBe('conflict');
    await requestChanges(b, p.proposalId);
    expect((await refusal(submitAs(proposer, p.proposalId, { title: 'x' }, open))).code).toBe(
      'precondition-failed',
    );
    expect((await refusal(submitAs(proposer, p.proposalId, { title: '' }))).code).toBe(
      'validation-failed',
    );
    expect((await fresh(p.proposalId)).status).toBe('changes-requested');
    await withdraw(f.db, proposer, { proposalId: p.proposalId });
    expect((await refusal(submitAs(proposer, p.proposalId, { title: 'y' }))).code).toBe(
      'already-decided',
    );
  });

  it('BR3.1: an out-of-date proposal is rebased onto the current version and returns to open', async () => {
    const a = await f.person('Contributor');
    const proposer = await f.person('Contributor');
    const item = await f.item('acme', { owners: [user(a.id)], title: 'Old' });
    const mine = await f.raise(proposer, item, { content: 'Mine' });
    const other = await f.raise(f.contributor(), item, { title: 'Other' });
    await decideAs(a, other.proposalId, {});
    expect((await fresh(mine.proposalId)).status).toBe('out-of-date');
    const now = (await f.current(item.itemId)).versionId;
    const rebased = await submitAs(proposer, mine.proposalId, { content: 'Mine, rebased' });
    expect(rebased).toMatchObject({ status: 'open', revision: 2, baseVersionId: now });
  });

  it('BR2.8: the proposer withdraws; the history records it, then it is final', async () => {
    const { a, proposer, p } = await setup();
    const done = await withdraw(f.db, proposer, { proposalId: p.proposalId });
    expect(done.status).toBe('withdrawn');
    const d = (
      await f.su(`SELECT outcome, decider_id FROM decisions WHERE proposal_id = $1`, [p.proposalId])
    ).rows[0]!;
    expect(d).toMatchObject({ outcome: 'withdrawn', decider_id: proposer.id });
    expect((await refusal(decideAs(a, p.proposalId, {}))).code).toBe('already-decided');
    expect((await refusal(withdraw(f.db, proposer, { proposalId: p.proposalId }))).code).toBe(
      'already-decided',
    );
  });

  it('refuses a withdrawal by anyone else, unless an Admin withdraws for a deactivated proposer (BR2.11)', async () => {
    const { a, p } = await setup();
    expect((await refusal(withdraw(f.db, a, { proposalId: p.proposalId }))).code).toBe('forbidden');
    const gone = await f.person('Contributor');
    const item = await f.item('acme', { owners: [user(a.id)] });
    const q = await f.raise(gone, item);
    await f.su(`UPDATE "user" SET status = 'deactivated' WHERE id = $1`, [gone.id]);
    expect((await refusal(withdraw(f.db, a, { proposalId: q.proposalId }))).code).toBe('forbidden');
    expect((await withdraw(f.db, f.admin(), { proposalId: q.proposalId })).status).toBe(
      'withdrawn',
    );
  });
});
