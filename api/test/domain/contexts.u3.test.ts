import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ProposalChanges } from '@ce/db/schema';
import { createDb, type Db } from '../../src/db/pool.ts';
import { withOrganisation } from '../../src/db/with-organisation.ts';
import { KnowledgeGraphWriter } from '../../src/knowledge-graph/index.ts';
import { kgFixture, type KgFixture, type KgItem } from '../kg-fixture.ts';

/** W5 (BR6.1 to BR6.5, BR3.4): contexts, approval rules, the governing context, no loops. */
describe('contexts and who may approve', () => {
  let f: KgFixture;
  let priya: string, maria: string, carl: string;
  let company: KgItem, costs: KgItem, sales: KgItem, discount: KgItem;
  const apply = (proposalId: string) =>
    f.inOrg('acme', (trx) =>
      KnowledgeGraphWriter.applyApprovedChange(trx, { proposalId, approvedBy: f.s.acme.ownerId }),
    );
  const change = async (item: KgItem, changes: ProposalChanges) =>
    apply((await f.proposal('acme', { item: await f.current(item.itemId), changes })).proposalId);
  const approvers = (itemId: string) =>
    f.inOrg('acme', (trx) => KnowledgeGraphWriter.approversFor(trx, { itemId }));
  const user = (id: string) => [{ kind: 'user' as const, ref_id: id }];

  beforeAll(async () => {
    f = await kgFixture();
    [priya, maria, carl] = (await Promise.all(
      [1, 2, 3].map(async () => (await f.addPerson('acme', 'Contributor')).id),
    )) as [string, string, string];
    company = await f.item('acme', { title: 'Company', type: 'context', owners: user(carl) });
    costs = await f.item('acme', {
      title: 'Cut costs',
      type: 'context',
      owners: user(carl),
      approvalRule: 'item-owners-only',
    });
    sales = await f.item('acme', {
      title: 'Sales team rules',
      type: 'context',
      owners: user(maria),
    });
    discount = await f.item('acme', { title: 'Discounts above 20%', owners: user(priya) });
    await f.link('acme', discount, sales, 'in-context');
    await f.link('acme', sales, costs, 'in-context');
    await f.link('acme', costs, company, 'in-context');
  });
  afterAll(() => f.close());

  it('uses the highest context with a rule, and names it as the governing context', async () => {
    expect(await approvers(discount.itemId)).toEqual({
      approvers: [priya],
      rule: 'item-owners-only',
      governingContextId: costs.itemId,
      unowned: false,
    });
  });

  it("uses the governing context's owners for context-owners-only", async () => {
    await change(company, { approvalRule: 'context-owners-only' });
    expect(await approvers(discount.itemId)).toMatchObject({
      approvers: [carl],
      rule: 'context-owners-only',
      governingContextId: company.itemId,
    });
    await change(company, { approvalRule: null });
  });

  it('passes through an archived context: with no rule above, item or nearest context owners', async () => {
    await change(costs, { status: 'archived' });
    const r = await approvers(discount.itemId);
    expect(r).toMatchObject({ rule: 'item-or-context-owners', governingContextId: null });
    expect(r.approvers.sort()).toEqual([maria, priya].sort());
  });

  it('uses item owners only for an item in no context, and for a create proposal its form', async () => {
    const loose = await f.item('acme', { title: 'Loose', owners: user(priya) });
    expect(await approvers(loose.itemId)).toMatchObject({
      approvers: [priya],
      rule: 'item-owners-only',
      governingContextId: null,
    });
    const r = await f.inOrg('acme', (trx) =>
      KnowledgeGraphWriter.approversFor(trx, { owners: user(carl), contextId: sales.itemId }),
    );
    expect(r.approvers.sort()).toEqual([carl, maria].sort());
  });

  it("falls back to U2's approvers when nobody is left to approve", async () => {
    const orphan = await f.item('acme', { title: 'Orphan', owners: user(carl) });
    await f.removeOwner('acme', orphan, carl);
    const r = await approvers(orphan.itemId);
    expect(r.unowned).toBe(true);
    expect(r.approvers).toContain(f.s.acme.ownerId);
  });

  it('refuses an in-context link to a non-context, a second context, an approval rule off a context', async () => {
    const thing = await f.item('acme', { title: 'Thing' });
    const plain = await f.item('acme', { title: 'Plain' });
    await expect(
      change(thing, { addLinks: [{ toItemId: plain.itemId, linkType: 'in-context' }] }),
    ).rejects.toMatchObject({ errors: [{ field: 'addLinks[0].toItemId' }] });
    await expect(
      change(discount, { addLinks: [{ toItemId: company.itemId, linkType: 'in-context' }] }),
    ).rejects.toMatchObject({ errors: [{ field: 'addLinks[0]' }] });
    await expect(change(thing, { approvalRule: 'item-owners-only' })).rejects.toMatchObject({
      errors: [{ field: 'approvalRule' }],
    });
    // Moving context in one change: remove the old link and add the new one.
    await change(discount, {
      removeLinks: [{ toItemId: sales.itemId, linkType: 'in-context' }],
      addLinks: [{ toItemId: company.itemId, linkType: 'in-context' }],
    });
  });

  it('refuses a loop', async () => {
    await expect(
      change(company, { addLinks: [{ toItemId: sales.itemId, linkType: 'in-context' }] }),
    ).rejects.toMatchObject({ errors: [{ field: 'addLinks[0].toItemId' }] });
  });

  it('lets only one of two concurrent changes A-in-B and B-in-A through', async () => {
    const a = await f.item('acme', { title: 'Ctx A', type: 'context' });
    const b = await f.item('acme', { title: 'Ctx B', type: 'context' });
    const pa = await f.proposal('acme', {
      item: a,
      changes: { addLinks: [{ toItemId: b.itemId, linkType: 'in-context' }] },
    });
    const pb = await f.proposal('acme', {
      item: b,
      changes: { addLinks: [{ toItemId: a.itemId, linkType: 'in-context' }] },
    });
    const db: Db = createDb(f.t.url('ce_api'), 4);
    try {
      const run = (proposalId: string) =>
        withOrganisation(db, f.orgId('acme'), (trx) =>
          KnowledgeGraphWriter.applyApprovedChange(trx, {
            proposalId,
            approvedBy: f.s.acme.ownerId,
          }),
        );
      const results = await Promise.allSettled([run(pa.proposalId), run(pb.proposalId)]);
      expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    } finally {
      await db.destroy();
    }
  });

  it("never names another organisation's people or contexts", async () => {
    const r = await f.inOrg('globex', (trx) =>
      KnowledgeGraphWriter.approversFor(trx, { owners: user(priya), contextId: sales.itemId }),
    );
    expect(r.approvers).not.toContain(priya);
    expect(r.approvers).not.toContain(maria);
    expect(r.governingContextId).toBeNull();
  });
});
