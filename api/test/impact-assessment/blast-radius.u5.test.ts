import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { blastRadius } from '../../src/impact-assessment/blast-radius.ts';
import type { ProposedChange } from '../../src/impact-assessment/types.ts';
import { KnowledgeGraphReader } from '../../src/knowledge-graph/index.ts';
import { kgFixture, type KgFixture, type KgItem } from '../kg-fixture.ts';

/** BR1.1 to BR1.3, BR6.1, NFR5.5; AC2.9.1: what a change affects, read through U3. */
describe('blast radius', () => {
  let f: KgFixture;
  let rule: KgItem;
  let p1: KgItem;
  let p2: KgItem;
  let system: KgItem;
  let decision: KgItem;
  let x: KgItem;
  let y: KgItem;
  let gone: KgItem;
  let loose: KgItem;
  let foreign: KgItem;

  beforeAll(async () => {
    f = await kgFixture();
    rule = await f.item('acme', { type: 'business-rule-or-policy', title: 'Refund rule' });
    p1 = await f.item('acme', { type: 'process', title: 'Refund process' });
    p2 = await f.item('acme', { type: 'process', title: 'Complaints process' });
    system = await f.item('acme', { type: 'system', title: 'Billing system' });
    decision = await f.item('acme', { type: 'decision', title: 'Refund decision' });
    x = await f.item('acme', { type: 'glossary-term', title: 'Refund' });
    y = await f.item('acme', { type: 'team', title: 'Finance team' });
    gone = await f.item('acme', { type: 'process', title: 'Old process', status: 'archived' });
    loose = await f.item('acme', { type: 'process', title: 'Unlinked process' });
    foreign = await f.item('globex', { type: 'process', title: 'Globex process' });
    for (const to of [p1, p2, system, decision, gone]) await f.link('acme', rule, to);
    await f.link('acme', p1, x);
    await f.link('acme', y, decision);
  });
  afterAll(() => f.close());
  afterEach(() => vi.restoreAllMocks());

  const radius = (changes: ProposedChange[], org: 'acme' | 'globex' = 'acme') =>
    f.inOrg(org, (trx) => blastRadius(trx, changes));
  const update = (item: KgItem, type = 'process'): ProposedChange => ({
    action: 'update',
    itemId: item.itemId,
    typeKey: type,
    title: 'Changed',
  });

  it('AC2.9.1: a rule linked to 2 processes, 1 system and 1 decision lists all 4, plus their neighbours one further', async () => {
    const r = await radius([update(rule, 'business-rule-or-policy')]);
    expect([...r.directlyAffected].sort()).toEqual(
      [p1, p2, system, decision].map((i) => i.itemId).sort(),
    );
    expect([...r.oneLinkFurther].sort()).toEqual([x.itemId, y.itemId].sort());
    expect(r.changed.map((c) => c.itemId)).toEqual([rule.itemId]);
    expect(r.liveLinks.get(rule.itemId)).toBe(4);
  });

  it('never lists the changed items themselves', async () => {
    const r = await radius([update(rule), update(p1)]);
    const listed = [...r.directlyAffected, ...r.oneLinkFurther];
    expect(listed).not.toContain(rule.itemId);
    expect(listed).not.toContain(p1.itemId);
    expect(r.directlyAffected).toContain(x.itemId);
  });

  it('drops archived items, linked or named in a link', async () => {
    const r = await radius([
      { action: 'link', itemId: loose.itemId, typeKey: 'process', links: [gone.itemId] },
      update(rule),
    ]);
    expect([...r.directlyAffected, ...r.oneLinkFurther]).not.toContain(gone.itemId);
  });

  it('BR1.3: a create lists only the items it links to, and their neighbours one further', async () => {
    const r = await radius([
      { action: 'create', typeKey: 'process', title: 'New', links: [p1.itemId] },
    ]);
    expect(r.directlyAffected).toEqual([p1.itemId]);
    expect([...r.oneLinkFurther].sort()).toEqual([rule.itemId, x.itemId].sort());
    expect(r.changed).toEqual([]);
  });

  it('a link or unlink lists the items being linked or unlinked', async () => {
    const r = await radius([
      { action: 'link', itemId: loose.itemId, typeKey: 'process', links: [x.itemId] },
    ]);
    expect(r.directlyAffected).toEqual([x.itemId]);
    expect(r.oneLinkFurther).toEqual([p1.itemId]);
  });

  it('NFR5.5: several changes are read with one getItems and one neighbours call', async () => {
    const getItems = vi.spyOn(KnowledgeGraphReader, 'getItems');
    const neighbours = vi.spyOn(KnowledgeGraphReader, 'neighbours');
    await radius([
      update(rule),
      update(p2),
      { action: 'create', typeKey: 'process', title: 'New', links: [y.itemId] },
      { action: 'archive', itemId: loose.itemId, typeKey: 'process' },
    ]);
    expect(getItems).toHaveBeenCalledTimes(1);
    expect(neighbours).toHaveBeenCalledTimes(1);
    expect(neighbours.mock.calls[0]?.[2]).toBe(2);
  });

  it('BR6.1: an item id from another organisation is not found and leaves the result', async () => {
    const r = await radius([
      update(foreign),
      { action: 'create', typeKey: 'process', title: 'New', links: [foreign.itemId, 'not-a-uuid'] },
    ]);
    expect(r).toMatchObject({ changed: [], directlyAffected: [], oneLinkFurther: [] });
    const fromGlobex = await radius([update(rule)], 'globex');
    expect(fromGlobex).toMatchObject({ changed: [], directlyAffected: [], oneLinkFurther: [] });
  });

  it('a changed item with no links gives empty lists', async () => {
    const r = await radius([update(loose)]);
    expect(r).toMatchObject({ directlyAffected: [], oneLinkFurther: [] });
    expect(r.changed.map((c) => c.itemId)).toEqual([loose.itemId]);
    expect(r.liveLinks.get(loose.itemId) ?? 0).toBe(0);
  });
});
