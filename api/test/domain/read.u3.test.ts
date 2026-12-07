import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { KnowledgeGraphReader } from '../../src/knowledge-graph/index.ts';
import { kgFixture, type KgFixture, type KgItem } from '../kg-fixture.ts';

const DAY = 86_400_000;

/** W2, W7 (BR8.1 to BR8.4, BR5.3, BR7.2): item read, freshness, restricted sources, traversal. */
describe('reading the knowledge graph', () => {
  let f: KgFixture;
  let item: KgItem;
  let linked: KgItem;
  const read = (role: string, itemId = item.itemId, now = new Date()) =>
    f.inOrg('acme', (trx) => KnowledgeGraphReader.readItem(trx, itemId, { role, now }));

  beforeAll(async () => {
    f = await kgFixture();
    item = await f.item('acme', {
      title: 'Payroll cut-off',
      approvedAt: new Date(Date.now() - 10 * DAY),
      reviewPeriodDays: 30,
      sources: [
        { kind: 'manual', title: 'HR handbook', url: 'https://hr.example' },
        { kind: 'system', title: 'Slack thread', excerpt: 'MARKER-SECRET', adminOnly: true },
      ],
    });
    linked = await f.item('acme', { title: 'Payslips', status: 'archived' });
    await f.link('acme', item, linked, 'relates-to');
  });
  afterAll(() => f.close());

  it('returns the current version with owners, review data and links, archived ends marked', async () => {
    const r = await read('Contributor');
    expect(r).toMatchObject({
      itemId: item.itemId,
      title: 'Payroll cut-off',
      owners: [{ kind: 'user', ref_id: f.s.acme.ownerId }],
      unowned: false,
      reviewPeriodDays: 30,
      freshness: 'fresh',
      links: [{ itemId: linked.itemId, state: 'archived' }],
    });
  });

  it('labels the item stale once its review period has passed', async () => {
    expect((await read('Reader', item.itemId, new Date(Date.now() + 25 * DAY)))!.freshness).toBe(
      'stale',
    );
  });

  it('shows "restricted" instead of an Admin-only excerpt to anyone but an Admin', async () => {
    const forContributor = JSON.stringify((await read('Contributor'))!.sources);
    expect(forContributor).not.toContain('MARKER-SECRET');
    expect((await read('Contributor'))!.sources[1]).toEqual({
      kind: 'system',
      title: 'Slack thread',
      restricted: true,
    });
    expect(JSON.stringify((await read('Admin'))!.sources)).toContain('MARKER-SECRET');
  });

  it('says "unowned" when no active owner is left', async () => {
    const orphan = await f.item('acme', { title: 'Orphan' });
    await f.removeOwner('acme', orphan, f.s.acme.ownerId);
    expect(await read('Reader', orphan.itemId)).toMatchObject({ owners: [], unowned: true });
  });

  it('reads items as they stood at a time', async () => {
    const at = new Date();
    // Approved strictly after `at`: both can fall in the same millisecond otherwise.
    await f.version('acme', item, {
      title: 'Payroll cut-off (new)',
      approvedAt: new Date(at.getTime() + 1),
    });
    const [then] = await f.inOrg('acme', (trx) =>
      KnowledgeGraphReader.getItems(trx, [item.itemId], { atTime: at }),
    );
    expect(then).toMatchObject({ itemId: item.itemId, title: 'Payroll cut-off' });
    const [now] = await f.inOrg('acme', (trx) => KnowledgeGraphReader.getItems(trx, [item.itemId]));
    expect(now).toMatchObject({ title: 'Payroll cut-off (new)' });
  });

  it('traverses at depth 1 or 2 only', async () => {
    await expect(
      f.inOrg('acme', (trx) => KnowledgeGraphReader.neighbours(trx, [item.itemId], 3)),
    ).rejects.toMatchObject({ code: 'validation-failed' });
    const r = await f.inOrg('acme', (trx) =>
      KnowledgeGraphReader.neighbours(trx, [item.itemId], 1, { includeArchived: true }),
    );
    expect(r.itemIds).toEqual([linked.itemId]);
  });

  it("finds nothing of another organisation's item", async () => {
    expect(
      await f.inOrg('globex', (trx) =>
        KnowledgeGraphReader.readItem(trx, item.itemId, { role: 'Admin' }),
      ),
    ).toBeUndefined();
  });
});
