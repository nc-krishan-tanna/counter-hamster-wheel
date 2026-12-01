import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { linksLiveAt, liveLinksOf, neighbours } from '../../src/knowledge-graph/repo/links.ts';
import { kgFixture, type KgFixture, type KgItem } from '../kg-fixture.ts';

const T = (h: number) => new Date(Date.UTC(2026, 10, 1, h));

/** BR8.3 traversal both ways, BR4.2 archived ends, BR8.4 links live at a time. */
describe('links repository', () => {
  let f: KgFixture;
  let a: KgItem, b: KgItem, c: KgItem, d: KgItem, gone: KgItem;
  let removed: string;
  beforeAll(async () => {
    f = await kgFixture();
    [a, b, c, d] = (await Promise.all(
      ['A', 'B', 'C', 'D'].map((title) => f.item('acme', { title, approvedAt: T(0) })),
    )) as [KgItem, KgItem, KgItem, KgItem];
    gone = await f.item('acme', { title: 'Gone', status: 'archived', approvedAt: T(0) });
    await f.link('acme', a, b, 'relates-to', T(1)); // A -> B
    await f.link('acme', c, b, 'depends-on', T(1)); // C -> B (B's incoming)
    await f.link('acme', c, d, 'part-of', T(1)); // C -> D
    await f.link('acme', a, gone, 'governs', T(1));
    removed = await f.link('acme', d, a, 'relates-to', T(1));
    await f.unlink(removed, d, T(3));
  });
  afterAll(() => f.close());

  const ids = (r: { itemIds: string[] }) => [...r.itemIds].sort();

  it('returns depth-1 neighbours in both directions over live links', async () => {
    const r = await f.inOrg('acme', (trx) => neighbours(trx, [b.itemId], 1));
    expect(ids(r)).toEqual([a.itemId, c.itemId].sort());
    expect(r.links).toHaveLength(2);
  });

  it('returns one further link away at depth 2', async () => {
    const r = await f.inOrg('acme', (trx) => neighbours(trx, [b.itemId], 2));
    expect(ids(r)).toEqual([a.itemId, c.itemId, d.itemId].sort());
  });

  it('leaves out archived ends and removed links unless archived are asked for', async () => {
    const plain = await f.inOrg('acme', (trx) => neighbours(trx, [a.itemId], 1));
    expect(ids(plain)).toEqual([b.itemId]);
    const all = await f.inOrg('acme', (trx) =>
      neighbours(trx, [a.itemId], 1, { includeArchived: true }),
    );
    expect(ids(all)).toEqual([b.itemId, gone.itemId].sort());
  });

  it("marks a link whose other end is archived, on the item's live links", async () => {
    const links = await f.inOrg('acme', (trx) => liveLinksOf(trx, a.itemId));
    expect(links.map((l) => [l.title, l.direction, l.state]).sort()).toEqual([
      ['B', 'outgoing', 'active'],
      ['Gone', 'outgoing', 'archived'],
    ]);
  });

  it('reads the links live at a past time', async () => {
    const at2 = await f.inOrg('acme', (trx) => linksLiveAt(trx, T(2)));
    expect(at2.map((l) => l.linkId)).toContain(removed);
    const at4 = await f.inOrg('acme', (trx) => linksLiveAt(trx, T(4)));
    expect(at4.map((l) => l.linkId)).not.toContain(removed);
    expect(await f.inOrg('acme', (trx) => linksLiveAt(trx, T(0)))).toEqual([]);
  });

  it("finds nothing from another organisation's item", async () => {
    const r = await f.inOrg('globex', (trx) => neighbours(trx, [b.itemId], 2));
    expect(r).toEqual({ links: [], itemIds: [] });
  });
});
