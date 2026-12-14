import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ProblemError } from '../../src/domain/errors.ts';
import { startDeadline } from '../../src/query/deadline.ts';
import { promptOf } from '../../../test/stub-model-provider.ts';
import type { KgItem } from '../kg-fixture.ts';
import { DAY, T0, dataOf, itemUrl, taskOf, u14Fixture, type U14Fixture } from './setup.ts';

/**
 * U14 plan Step 12 (WF1, WF2 steps 2 and 3; BR1.1, BR1.2, BR2.1 to BR2.3, BR3.2; AC3.6.2,
 * AC4.1.1 to AC4.1.3; NFR2.4, NFR5.1) against U3's real search and U4's stub provider.
 */
describe('labelled search', () => {
  let f: U14Fixture;
  let zeppelin: KgItem;
  let stale: KgItem;
  let pending: KgItem;
  let globexItem: KgItem;
  const many: KgItem[] = [];

  beforeAll(async () => {
    f = await u14Fixture();
    zeppelin = await f.item('acme', {
      type: 'business-rule-or-policy',
      title: 'Zeppelin travel rule',
      content: 'Staff may travel by zeppelin only with approval.',
      sources: [{ kind: 'system', title: 'HR wiki' }],
      approvedAt: new Date(T0.getTime() - DAY),
    });
    stale = await f.item('acme', {
      title: 'Airship maintenance',
      content: 'Airships are serviced monthly.',
      reviewPeriodDays: 30,
      approvedAt: new Date(T0.getTime() - 40 * DAY),
    });
    pending = await f.item('acme', {
      title: 'Airship booking',
      content: 'Book airships through the portal.',
      approvedAt: new Date(T0.getTime() - DAY),
    });
    await f.proposal('acme', {
      item: pending,
      changes: { content: 'PENDING-TEXT-never-shown book by phone' },
    });
    globexItem = await f.item('globex', { title: 'Globex airship policy', content: 'Airship.' });
    for (let i = 0; i < 12; i += 1)
      many.push(
        await f.item('acme', { title: `Balloon rule ${i}`, content: `Balloon number ${i}.` }),
      );
  });
  afterAll(() => f.closeAll());
  beforeEach(async () => {
    f.stub.mode = 'ok';
    f.stub.respond = undefined;
    f.stub.delayFor = undefined;
    f.stub.requests.length = 0;
    f.clock.now = new Date(T0);
    await f.removeModel();
    await f.configureModel('acme');
  });

  const reader = () => f.principal('acme', 'Reader', f.s.acme.ownerId);
  const ids = (rs: { itemId: string }[]) => rs.map((r) => r.itemId);

  it('plain search labels each result: owners with names, sources, freshness, last review, pending, url', async () => {
    const { results } = await f.query().search(reader(), { q: 'airship' }, itemUrl);
    expect(ids(results).sort()).toEqual([stale.itemId, pending.itemId].sort());
    const byId = new Map(results.map((r) => [r.itemId, r]));
    expect(byId.get(stale.itemId)).toMatchObject({
      freshness: 'stale',
      lastReviewedAt: new Date(T0.getTime() - 40 * DAY),
      pendingChange: false,
      url: itemUrl(stale.itemId),
      owners: [{ kind: 'user', ref_id: f.s.acme.ownerId, name: expect.any(String) }],
    });
    expect(byId.get(pending.itemId)).toMatchObject({ freshness: 'fresh', pendingChange: true });
    // Only the label: the pending text is never in the answer (BR1.2).
    expect(JSON.stringify(results)).not.toContain('PENDING-TEXT');
    // Plain search makes no model call (BR2.1).
    expect(f.stub.requests).toHaveLength(0);
  });

  it('shows sources, best match first, and limits to 1 to 500 characters and 1 to 50 results (BR2.3)', async () => {
    const { results } = await f.query().search(reader(), { q: 'zeppelin', limit: 5 }, itemUrl);
    expect(results[0]).toMatchObject({
      itemId: zeppelin.itemId,
      sources: [{ kind: 'system', title: 'HR wiki' }],
    });
    for (const bad of [
      { q: '' },
      { q: 'x'.repeat(501) },
      { q: 'x', limit: 51 },
      { q: 'x', limit: 0 },
    ])
      await expect(f.query().search(reader(), bad, itemUrl)).rejects.toBeInstanceOf(ProblemError);
  });

  it('never returns another organisation’s item, and a caller who may not read gets nothing, never a hidden marker (AC4.1.3)', async () => {
    const { results } = await f.query().search(reader(), { q: 'airship' }, itemUrl);
    expect(ids(results)).not.toContain(globexItem.itemId);
    const none = await f
      .query()
      .search(f.principal('acme', 'Nobody', f.s.acme.ownerId), { q: 'airship' }, itemUrl);
    expect(none).toEqual({ results: [] });
  });

  it("a question is searched with the light model's words (BR2.1, Q4)", async () => {
    f.script({ 'search-terms': () => ({ words: 'zeppelin' }) });
    const results = await f
      .query()
      .forQuestion(reader(), 'May I fly in a big gas bag?', itemUrl, startDeadline(28_000));
    expect(ids(results)).toEqual([zeppelin.itemId]);
    expect(f.stub.requests).toHaveLength(1);
    expect(dataOf(promptOf(f.stub.requests[0]!.body))).toEqual({
      question: 'May I fly in a big gas bag?',
    });
  });

  it("the question's own words are searched when the model is down or slower than 1.5 s (NFR2.4)", async () => {
    await f.removeModel();
    expect(
      ids(await f.query().forQuestion(reader(), 'zeppelin', itemUrl, startDeadline(28_000))),
    ).toEqual([zeppelin.itemId]);
    await f.configureModel('acme');
    f.script({ 'search-terms': () => ({ words: 'balloon' }) });
    f.stub.delayFor = (p) => (taskOf(p) === 'search-terms' ? 3_000 : 0);
    const started = performance.now();
    const results = await f
      .query()
      .forQuestion(reader(), 'zeppelin', itemUrl, startDeadline(28_000));
    expect(ids(results)).toEqual([zeppelin.itemId]);
    expect(performance.now() - started).toBeLessThan(2_800);
  });

  it('a question keeps the first 8 readable results of up to 50 (BR3.2)', async () => {
    f.script({ 'search-terms': () => ({ words: 'balloon' }) });
    const results = await f
      .query()
      .forQuestion(reader(), 'balloons?', itemUrl, startDeadline(28_000));
    expect(results).toHaveLength(8);
    const plain = await f.query().search(reader(), { q: 'balloon' }, itemUrl);
    expect(plain.results).toHaveLength(12);
    expect(ids(results)).toEqual(ids(plain.results).slice(0, 8));
  });
});
