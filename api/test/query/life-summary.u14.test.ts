import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { promptOf } from '../../../test/stub-model-provider.ts';
import type { KgItem } from '../kg-fixture.ts';
import { DAY, T0, dataOf, taskOf, u14Fixture, type U14Fixture } from './setup.ts';

interface SummaryData {
  item: { title: string };
  entries: { entryId: string; kind: string }[];
  olderEntries: number;
}

/**
 * U14 plan Step 18 (WF5; BR1.1, BR7.1 to BR7.4; AC4.5.1 to AC4.5.3; NFR10.5) against U3's real
 * history and U4's stub provider.
 */
describe('life summaries', () => {
  let f: U14Fixture;
  let rule: KgItem;
  const at = (days: number) => new Date(T0.getTime() - days * DAY);

  beforeAll(async () => {
    f = await u14Fixture();
    const first = await f.item('acme', { title: 'Refund rule', approvedAt: at(3) });
    rule = await f.version('acme', first, { title: 'Refund rule v2', approvedAt: at(2) });
    await f.su(
      `INSERT INTO review_confirmations (organisation_id, item_id, version_id, confirmed_by, confirmed_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [f.s.acme.organisationId, rule.itemId, rule.versionId, f.s.acme.ownerId, at(1)],
    );
  });
  afterAll(() => f.closeAll());
  beforeEach(async () => {
    f.stub.mode = 'ok';
    f.stub.requests.length = 0;
    f.clock.now = new Date(T0);
    await f.su('DELETE FROM life_summaries');
    await f.removeModel();
    await f.configureModel('acme');
    f.script({
      summarise: (p) => ({
        overview: 'A rule about refunds.',
        // The model's approvers and dates are never used (BR7.1).
        entries: dataOf<SummaryData>(p).entries.map((e, i) => ({
          entryId: e.entryId,
          text: `Line ${i + 1}`,
          approvedBy: 'Mallory',
          at: '1999-01-01',
        })),
      }),
    });
  });

  const reader = () => f.principal('acme', 'Reader');
  const summary = (itemId: string, who = reader()) => f.query().lifeSummary(who, itemId);
  const calls = () => f.stub.requests.filter((r) => taskOf(promptOf(r.body)) === 'summarise');
  const stored = async (itemId: string) =>
    (await f.su(`SELECT count(*)::int AS n FROM life_summaries WHERE item_id = $1`, [itemId]))
      .rows[0]!.n;

  it('lists each change oldest first with approvers and dates from the record (AC4.5.1, AC4.5.2, BR7.1, BR7.2)', async () => {
    const s = await summary(rule.itemId);
    expect(s).toMatchObject({
      status: 'ok',
      overview: 'A rule about refunds.',
      aiGenerated: true,
      generatedAt: T0,
    });
    if (s.status !== 'ok') throw new Error('expected ok');
    const owner = { refId: f.s.acme.ownerId, name: expect.any(String) };
    expect(s.entries).toEqual([
      {
        versionNumber: 1,
        kind: 'created',
        text: 'Line 1',
        approvedBy: [owner],
        at: at(3),
        flags: [],
      },
      {
        versionNumber: 2,
        kind: 'changed',
        text: 'Line 2',
        approvedBy: [owner],
        at: at(2),
        flags: [],
      },
      {
        versionNumber: null,
        kind: 'confirmed',
        text: 'Line 3',
        approvedBy: [owner],
        at: at(1),
        flags: [],
      },
    ]);
    expect(dataOf<SummaryData>(promptOf(calls()[0]!.body))).toMatchObject({
      item: { title: 'Refund rule v2' },
      olderEntries: 0,
    });
  });

  it('reuses a stored summary while the history mark matches and rebuilds it when it moves (BR7.4)', async () => {
    const own = await f.item('acme', { title: 'Payroll', approvedAt: at(5) });
    const a = await summary(own.itemId);
    f.clock.now = new Date(T0.getTime() + 60_000);
    const b = await summary(own.itemId);
    expect(b).toEqual(a);
    expect(calls()).toHaveLength(1);
    await f.version('acme', own, { content: 'Paid weekly.', approvedAt: at(0) });
    const c = await summary(own.itemId);
    expect(calls()).toHaveLength(2);
    expect(c).toMatchObject({ status: 'ok', generatedAt: f.clock.now });
    if (c.status === 'ok') expect(c.entries).toHaveLength(2);
    expect(await stored(own.itemId)).toBe(1);
  });

  it('with the model down it is unavailable, the old summary is not returned and nothing is stored (AC4.5.3, BR7.3, NFR10.5)', async () => {
    const own = await f.item('acme', { title: 'Leave', approvedAt: at(5) });
    await summary(own.itemId);
    await f.version('acme', own, { content: 'Changed.', approvedAt: at(0) });
    await f.removeModel();
    expect(await summary(own.itemId)).toEqual({ status: 'unavailable', aiGenerated: false });
    const { rows } = await f.su(
      `SELECT jsonb_array_length(entries)::int AS n FROM life_summaries WHERE item_id = $1`,
      [own.itemId],
    );
    expect(rows[0]!.n).toBe(1);
  });

  it('a reply missing an entry or naming an unknown one is invalid: unavailable, nothing stored (BR7.1)', async () => {
    const own = await f.item('acme', { title: 'Travel', approvedAt: at(5) });
    await f.version('acme', own, { content: 'Changed.', approvedAt: at(4) });
    f.script({
      summarise: (p) => ({
        overview: 'x',
        entries: [{ entryId: dataOf<SummaryData>(p).entries[0]!.entryId, text: 'only one' }],
      }),
    });
    expect((await summary(own.itemId)).status).toBe('unavailable');
    f.script({
      summarise: (p) => ({
        overview: 'x',
        entries: [
          ...dataOf<SummaryData>(p).entries.map((e) => ({ entryId: e.entryId, text: 't' })),
          { entryId: 'e999', text: 'made up' },
        ],
      }),
    });
    expect((await summary(own.itemId)).status).toBe('unavailable');
    expect(await stored(own.itemId)).toBe(0);
  });

  it('summarises the latest 100 entries and counts the older ones (BR7.1)', async () => {
    let item = await f.item('acme', { title: 'Busy', approvedAt: at(200) });
    for (let i = 1; i < 103; i += 1)
      item = await f.version('acme', item, { content: `v${i}`, approvedAt: at(200 - i) });
    const s = await summary(item.itemId);
    const sent = dataOf<SummaryData>(promptOf(calls()[0]!.body));
    expect(sent.entries).toHaveLength(100);
    expect(sent.olderEntries).toBe(3);
    if (s.status !== 'ok') throw new Error('expected ok');
    expect(s.entries[0]!.versionNumber).toBe(4);
    expect(s.entries.at(-1)!.versionNumber).toBe(103);
  });

  it('an item the caller cannot read, an unknown one or another organisation’s is 404 (BR1.1)', async () => {
    const theirs = await f.item('globex', { title: 'Globex rule' });
    for (const [who, id] of [
      [f.principal('acme', 'Nobody'), rule.itemId],
      [reader(), randomUUID()],
      [reader(), 'not-an-id'],
      [reader(), theirs.itemId],
    ] as const)
      await expect(summary(id, who)).rejects.toMatchObject({ code: 'not-found' });
    expect(calls()).toHaveLength(0);
  });
});
