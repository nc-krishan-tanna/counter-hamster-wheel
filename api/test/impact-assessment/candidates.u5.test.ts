import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { blastRadius } from '../../src/impact-assessment/blast-radius.ts';
import {
  buildCandidates,
  searchQuery,
  searchTextOf,
} from '../../src/impact-assessment/candidates.ts';
import type { ProposedChange } from '../../src/impact-assessment/types.ts';
import { KnowledgeGraphReader } from '../../src/knowledge-graph/index.ts';
import { kgFixture, type KgFixture, type KgItem } from '../kg-fixture.ts';

/** BR2.1, BR2.5, NFR5.3 (review R-01): which items the contradiction check compares. */
describe('contradiction candidates', () => {
  let f: KgFixture;
  const zebras: KgItem[] = [];
  const zebraDecisions: KgItem[] = [];
  let hub: KgItem;
  const spokes: KgItem[] = [];
  let far: KgItem;
  let long: KgItem;

  beforeAll(async () => {
    f = await kgFixture();
    for (let i = 0; i < 24; i += 1)
      zebras.push(await f.item('acme', { type: 'process', title: `Zebra crossing ${i}` }));
    for (let i = 0; i < 3; i += 1)
      zebraDecisions.push(await f.item('acme', { type: 'decision', title: `Zebra decision ${i}` }));
    hub = await f.item('acme', { type: 'system', title: 'Hub system' });
    for (let i = 0; i < 40; i += 1) {
      const s = await f.item('acme', { type: 'process', title: `Spoke ${i}` });
      spokes.push(s);
      await f.link('acme', hub, s);
    }
    far = await f.item('acme', { type: 'team', title: 'Far team' });
    await f.link('acme', spokes[0]!, far);
    long = await f.item('acme', {
      type: 'process',
      title: 'Long one',
      content: 'y'.repeat(5000),
      sources: [
        { kind: 'document', title: 'Secret doc', excerpt: 'EXCERPT-7731', adminOnly: true },
      ],
    });
    await f.link('acme', hub, long);
  });
  afterAll(() => f.close());
  afterEach(() => vi.restoreAllMocks());

  const candidates = (changes: ProposedChange[]) =>
    f.inOrg('acme', async (trx) => buildCandidates(trx, changes, await blastRadius(trx, changes)));

  it('builds the search text from the title and the first 500 characters of content, any word matching', () => {
    const content = `${'alpha '.repeat(90)}omega`; // "omega" starts at character 540
    const text = searchTextOf({ action: 'create', typeKey: 'process', title: 'Refund', content });
    expect(text?.length).toBeLessThanOrEqual(500);
    expect(text?.startsWith('Refund ')).toBe(true);
    expect(text).not.toContain('omega');
    expect(searchQuery('Refund: 20% off -now "quoted" or')).toBe(
      'refund or 20 or off or now or quoted',
    );
    expect(searchTextOf({ action: 'archive', itemId: hub.itemId, typeKey: 'system' })).toBe(
      undefined,
    );
  });

  it("searches the change's type first, then unfiltered, until 20 search results in all", async () => {
    const search = vi.spyOn(KnowledgeGraphReader, 'search');
    const set = await candidates([{ action: 'create', typeKey: 'decision', title: 'Zebra' }]);
    expect(search.mock.calls.map((c) => c[2]?.type)).toEqual(['decision', undefined]);
    expect(set.candidates).toHaveLength(20);
    expect(set.candidates.slice(0, 3).map((c) => c.type)).toEqual([
      'decision',
      'decision',
      'decision',
    ]);
    expect(set.leftOut).toBe(0);
  });

  it('removes the changed items before the cap of 20 (review R-01)', async () => {
    const changed = zebras[0]!;
    const set = await candidates([
      { action: 'update', itemId: changed.itemId, typeKey: 'process', title: 'Zebra crossing 0' },
    ]);
    expect(set.candidates.map((c) => c.itemId)).not.toContain(changed.itemId);
    expect(set.candidates).toHaveLength(20);
  });

  it('runs no search for an archive, link or unlink with no text', async () => {
    const search = vi.spyOn(KnowledgeGraphReader, 'search');
    const set = await candidates([
      { action: 'archive', itemId: spokes[1]!.itemId, typeKey: 'process' },
      { action: 'link', itemId: zebras[1]!.itemId, typeKey: 'process', links: [far.itemId] },
      { action: 'unlink', itemId: zebras[2]!.itemId, typeKey: 'process', links: [hub.itemId] },
    ]);
    expect(search).not.toHaveBeenCalled();
    expect(set.candidates.map((c) => c.itemId)).toContain(far.itemId);
  });

  it('keeps at most 50 in the order direct, one further, search, counting those left out', async () => {
    const set = await candidates([
      { action: 'update', itemId: hub.itemId, typeKey: 'system', title: 'Zebra hub' },
    ]);
    // 41 direct (40 spokes and the long one), 1 further, 20 from search: 62.
    expect(set.candidates).toHaveLength(50);
    expect(set.leftOut).toBe(12);
    const ids = set.candidates.map((c) => c.itemId);
    expect(new Set(ids.slice(0, 41))).toEqual(new Set([...spokes, long].map((s) => s.itemId)));
    expect(ids[41]).toBe(far.itemId);
    expect(
      ids.slice(42).every((id) => [...zebras, ...zebraDecisions].some((z) => z.itemId === id)),
    ).toBe(true);
  });

  it('cuts each candidate to 2,000 characters and sends no source or excerpt (BR2.5, NFR5.3)', async () => {
    const set = await candidates([{ action: 'archive', itemId: hub.itemId, typeKey: 'system' }]);
    const c = set.candidates.find((x) => x.itemId === long.itemId)!;
    expect(c.content).toHaveLength(2000);
    for (const x of set.candidates)
      expect(Object.keys(x).sort()).toEqual(['content', 'itemId', 'title', 'type']);
    expect(JSON.stringify(set)).not.toContain('EXCERPT-7731');
  });

  it('gives no candidates for an unlinked change with no text', async () => {
    const lone = await f.item('acme', { type: 'process', title: 'Lone' });
    const set = await candidates([{ action: 'archive', itemId: lone.itemId, typeKey: 'process' }]);
    expect(set).toEqual({ candidates: [], leftOut: 0 });
  });
});
