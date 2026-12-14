import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withOrganisation } from '../../src/db/with-organisation.ts';
import { decide } from '../../src/domain/decide.ts';
import { etagOf } from '../../src/domain/etag.ts';
import { ProblemError } from '../../src/domain/errors.ts';
import { withdraw } from '../../src/proposals/withdraw.ts';
import { getProposal } from '../../src/repo/proposals.ts';
import { u6Fixture, user, type U6Fixture } from './setup.ts';

/** Step 22, NFR2.x: ten actions at once on one proposal give one outcome and nothing half-written. */
describe('concurrent actions on one proposal', () => {
  let f: U6Fixture;
  beforeAll(async () => {
    f = await u6Fixture();
  });
  afterAll(() => f.close());

  it('approve, reject, request changes and withdraw at once: exactly one finishes the proposal', async () => {
    const owners = [await f.person('Contributor'), await f.person('Contributor')];
    const proposer = await f.person('Contributor');
    const item = await f.item('acme', { owners: [user(owners[0]!.id)], title: 'Before' });
    const p = await f.raise(proposer, item, { title: 'After' });
    const etag = etagOf(
      await withOrganisation(
        f.db,
        f.orgId('acme'),
        async (trx) => (await getProposal(trx, p.proposalId))!,
      ),
    );
    const owner = owners[0]!;
    const attempts = [
      ...Array.from({ length: 4 }, () =>
        decide(f.db, owner, { proposalId: p.proposalId, outcome: 'approve', ifMatch: etag }),
      ),
      ...Array.from({ length: 3 }, () =>
        decide(f.db, owner, {
          proposalId: p.proposalId,
          outcome: 'reject',
          comment: 'No',
          ifMatch: etag,
        }),
      ),
      ...Array.from({ length: 2 }, () =>
        decide(f.db, owner, {
          proposalId: p.proposalId,
          outcome: 'request-changes',
          comment: 'Edit',
          ifMatch: etag,
        }),
      ),
      withdraw(f.db, proposer, { proposalId: p.proposalId }),
    ];
    const settled = await Promise.allSettled(attempts);
    const won = settled.filter((s) => s.status === 'fulfilled');
    expect(won).toHaveLength(1);
    for (const s of settled)
      if (s.status === 'rejected') {
        expect(s.reason).toBeInstanceOf(ProblemError);
        expect(['precondition-failed', 'already-decided']).toContain(
          (s.reason as ProblemError).code,
        );
      }
    const status = (
      await f.su(`SELECT status FROM proposals WHERE proposal_id = $1`, [p.proposalId])
    ).rows[0]!.status;
    const decisions = (
      await f.su(`SELECT outcome FROM decisions WHERE proposal_id = $1`, [p.proposalId])
    ).rows;
    const versions = (
      await f.su(`SELECT count(*)::int AS n FROM item_versions WHERE item_id = $1`, [item.itemId])
    ).rows[0]!.n;
    expect(decisions.length).toBeLessThanOrEqual(1);
    expect(versions).toBe(status === 'approved' ? 2 : 1);
    expect(['approved', 'rejected', 'changes-requested', 'withdrawn']).toContain(status);
  });

  it('two owners approving at once record both approvals and apply the change once', async () => {
    const a = await f.person('Contributor');
    const b = await f.person('Contributor');
    const item = await f.item('acme', { owners: [user(a.id), user(b.id)], title: 'Before' });
    const p = await f.raise(f.contributor(), item, { title: 'After' });
    const etag = `"${p.proposalId}:open"`;
    const results = await Promise.allSettled(
      [a, b].map(async (who) => {
        // The one who arrives second sees the other's approval and its own ETag is then stale.
        try {
          return await decide(f.db, who, {
            proposalId: p.proposalId,
            outcome: 'approve',
            ifMatch: etag,
          });
        } catch (e) {
          if (e instanceof ProblemError && e.code === 'precondition-failed')
            return decide(f.db, who, {
              proposalId: p.proposalId,
              outcome: 'approve',
              ifMatch: etagOf(
                await withOrganisation(
                  f.db,
                  f.orgId('acme'),
                  async (trx) => (await getProposal(trx, p.proposalId))!,
                ),
              ),
            });
          throw e;
        }
      }),
    );
    expect(results.every((r) => r.status === 'fulfilled')).toBe(true);
    expect(
      (
        await f.su(`SELECT count(*)::int AS n FROM approvals WHERE proposal_id = $1`, [
          p.proposalId,
        ])
      ).rows[0]!.n,
    ).toBe(2);
    expect(
      (await f.su(`SELECT count(*)::int AS n FROM item_versions WHERE item_id = $1`, [item.itemId]))
        .rows[0]!.n,
    ).toBe(2);
    expect(
      (
        await f.su(`SELECT count(*)::int AS n FROM decisions WHERE proposal_id = $1`, [
          p.proposalId,
        ])
      ).rows[0]!.n,
    ).toBe(1);
  });
});
