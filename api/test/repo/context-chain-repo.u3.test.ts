import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { contextChain } from '../../src/knowledge-graph/repo/contexts.ts';
import { kgFixture, type KgFixture, type KgItem } from '../kg-fixture.ts';

/** BR6.3: the "in context" chain upwards, archived contexts passed through, 50-step stop. */
describe('context chain repository', () => {
  let f: KgFixture;
  let rule: KgItem, sales: KgItem, costs: KgItem, top: KgItem;
  beforeAll(async () => {
    f = await kgFixture();
    top = await f.item('acme', { title: 'Company', type: 'context' });
    costs = await f.item('acme', {
      title: 'Cut costs',
      type: 'context',
      approvalRule: 'item-owners-only',
      status: 'archived',
    });
    sales = await f.item('acme', { title: 'Sales team rules', type: 'context' });
    rule = await f.item('acme', { title: 'Discounts above 20%' });
    await f.link('acme', rule, sales, 'in-context');
    await f.link('acme', sales, costs, 'in-context');
    await f.link('acme', costs, top, 'in-context');
  });
  afterAll(() => f.close());

  it('walks from the item upwards, nearest context first', async () => {
    const chain = await f.inOrg('acme', (trx) => contextChain(trx, rule.itemId));
    expect(chain.map((c) => c.itemId)).toEqual([sales.itemId, costs.itemId, top.itemId]);
  });

  it('includes the start when asked (a create proposal names its context)', async () => {
    const chain = await f.inOrg('acme', (trx) =>
      contextChain(trx, sales.itemId, { includeStart: true }),
    );
    expect(chain.map((c) => c.itemId)).toEqual([sales.itemId, costs.itemId, top.itemId]);
  });

  it('passes through an archived context, returning its status and rule', async () => {
    const chain = await f.inOrg('acme', (trx) => contextChain(trx, rule.itemId));
    expect(chain[1]).toMatchObject({ status: 'archived', approvalRule: 'item-owners-only' });
    expect(chain[0]!.owners).toEqual([{ kind: 'user', ref_id: f.s.acme.ownerId }]);
  });

  it('stops with an error on a chain longer than 50 steps', async () => {
    let below = await f.item('acme', { title: 'Deep 0', type: 'context' });
    const bottom = below;
    for (let i = 1; i <= 51; i += 1) {
      const above = await f.item('acme', { title: `Deep ${i}`, type: 'context' });
      await f.link('acme', below, above, 'in-context');
      below = above;
    }
    await expect(f.inOrg('acme', (trx) => contextChain(trx, bottom.itemId))).rejects.toThrow(/50/);
  });

  it("never walks into another organisation's contexts", async () => {
    expect(await f.inOrg('globex', (trx) => contextChain(trx, rule.itemId))).toEqual([]);
  });
});
