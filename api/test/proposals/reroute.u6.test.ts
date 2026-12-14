import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Principal } from '../../src/access/principal.ts';
import { withOrganisation } from '../../src/db/with-organisation.ts';
import { decide } from '../../src/domain/decide.ts';
import { etagOf } from '../../src/domain/etag.ts';
import { propose } from '../../src/domain/propose.ts';
import { handleUserDeactivated } from '../../src/knowledge-graph/index.ts';
import type { KgItem } from '../kg-fixture.ts';
import { reroute } from '../../src/proposals/reroute.ts';
import { listParties } from '../../src/proposals/repo.ts';
import { getProposal } from '../../src/repo/proposals.ts';
import { group, u6Fixture, user, type U6Fixture } from './setup.ts';

/** Step 30: BR6.1 (AC5.5.x, NFR10.4): waiting proposals follow the owners who leave. */
describe('reroute when an owner leaves', () => {
  let f: U6Fixture;
  const notices: string[] = [];
  const notify = {
    notify: async (_t: unknown, id: string, kind: string) => void notices.push(`${kind}:${id}`),
  };
  beforeAll(async () => {
    f = await u6Fixture();
  });
  afterAll(() => f.close());

  const parties = async (proposalId: string) =>
    (await f.inOrg('acme', (trx) => listParties(trx, proposalId, 1)))
      .map((p) => `${p.ownerKind}:${p.ownerRef ?? ''}`)
      .sort();
  const fresh = (id: string) =>
    withOrganisation(f.db, f.orgId('acme'), async (trx) => (await getProposal(trx, id))!);
  const leave = async (who: Principal, calls: string[][] = []) => {
    await f.su(`UPDATE "user" SET status = 'deactivated' WHERE id = $1`, [who.id]);
    await handleUserDeactivated(
      {
        db: f.db,
        notify: notify as never,
        reroute: async (trx, ids) => {
          calls.push(ids);
          await reroute(trx, ids);
        },
      },
      { organisationId: f.orgId('acme'), payload: { userId: who.id } },
    );
    return calls;
  };

  it("drops the leaver's party, keeps the others, and keeps an approval already given", async () => {
    const a = await f.person('Contributor');
    const b = await f.person('Contributor');
    const c = await f.person('Contributor');
    const item = await f.item('acme', { owners: [user(a.id), user(b.id), user(c.id)] });
    const p = await f.raise(f.contributor(), item);
    await decide(f.db, c, {
      proposalId: p.proposalId,
      outcome: 'approve',
      ifMatch: etagOf(await fresh(p.proposalId)),
    });
    const calls = await leave(a);
    expect(calls).toEqual([[item.itemId]]);
    expect(await parties(p.proposalId)).toEqual([`user:${b.id}`, `user:${c.id}`].sort());
    const kept = await f.inOrg('acme', (trx) => listParties(trx, p.proposalId, 1));
    expect(kept.find((x) => x.ownerRef === c.id)?.satisfiedByApprovalId).toBeTruthy();
    // The remaining owner still finishes it.
    expect(
      (
        await decide(f.db, b, {
          proposalId: p.proposalId,
          outcome: 'approve',
          ifMatch: etagOf(await fresh(p.proposalId)),
        })
      ).proposal.status,
    ).toBe('approved');
  });

  it('an item left with no owners goes to Approvers and Admins as its one party', async () => {
    const a = await f.person('Contributor');
    const item = await f.item('acme', { owners: [user(a.id)] });
    const p = await f.raise(f.contributor(), item, { owners: [user(f.contributor().id)] });
    await leave(a);
    expect(await parties(p.proposalId)).toEqual(['pool:']);
    expect(
      (
        await decide(f.db, await f.person('Approver'), {
          proposalId: p.proposalId,
          outcome: 'approve',
          ifMatch: etagOf(await fresh(p.proposalId)),
        })
      ).proposal.status,
    ).toBe('approved');
  });

  it("proposals whose parties come from the leaver's context, and creates under it, are rerouted too; a repeat changes nothing", async () => {
    const owner = await f.person('Contributor');
    const itemOwner = await f.person('Contributor');
    const { ctx, item } = await f.inContext('context-owners-only', user(owner.id), [
      user(itemOwner.id),
    ]);
    const onItem = await f.raise(f.contributor(), item);
    const create = await propose(
      f.db,
      f.contributor(),
      {
        kind: 'create',
        reason: 'New',
        changes: {
          title: 'Fresh',
          type: 'process',
          content: 'x',
          owners: [user(itemOwner.id)],
          addLinks: [{ toItemId: ctx.itemId, linkType: 'in-context' }],
        },
      },
      { idempotencyKey: randomUUID(), channel: 'web' },
    );
    expect(await parties(onItem.proposalId)).toEqual([`user:${owner.id}`]);
    await leave(owner);
    expect(await parties(onItem.proposalId)).toEqual(['pool:']);
    expect(await parties(create.proposalId)).not.toContain(`user:${owner.id}`);
    const before = await f.inOrg('acme', (trx) => listParties(trx, onItem.proposalId, 1));
    await f.inOrg('acme', (trx) => reroute(trx, [ctx.itemId]));
    const after = await f.inOrg('acme', (trx) => listParties(trx, onItem.proposalId, 1));
    expect(after.map((x) => x.partyId)).toEqual(before.map((x) => x.partyId));
  });

  it('also reroutes when a group loses its last active member, and takes the item locks once in ascending order', async () => {
    const m = await f.person('Contributor');
    const g = await f.makeGroup([m]);
    const item = await f.item('acme', { owners: [group(g)] });
    const p = await f.raise(f.contributor(), item);
    expect(await parties(p.proposalId)).toEqual([`group:${g}`]);
    const calls = await leave(m);
    expect(calls.flat()).toContain(item.itemId);
    expect(await parties(p.proposalId)).toEqual(['pool:']);
    for (const ids of calls) expect(ids).toEqual([...ids].sort());
  });

  it('NFR1.6: 200 waiting proposals reroute within 10 seconds', async () => {
    const a = await f.person('Contributor');
    const keeper = await f.person('Contributor');
    const items: KgItem[] = [];
    for (let i = 0; i < 40; i++)
      items.push(await f.item('acme', { owners: [user(a.id), user(keeper.id)] }));
    for (let i = 0; i < 200; i += 20)
      await Promise.all(
        Array.from({ length: 20 }, (_, k) =>
          f.raise(f.contributor(), items[(i + k) % items.length]!, { title: `T ${i + k}` }),
        ),
      );
    await f.su(`UPDATE "user" SET status = 'deactivated' WHERE id = $1`, [a.id]);
    const started = performance.now();
    await f.inOrg('acme', (trx) =>
      reroute(
        trx,
        items.map((x) => x.itemId),
      ),
    );
    expect(performance.now() - started).toBeLessThan(10_000);
  });
});
