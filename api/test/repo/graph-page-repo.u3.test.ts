import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { graphPage, GRAPH_PAGE_MAX } from '../../src/knowledge-graph/repo/graph.ts';
import { kgFixture, type KgFixture, type KgItem } from '../kg-fixture.ts';

const T = (h: number) => new Date(Date.UTC(2026, 10, 1, h));

/** NFR3.1, BR8.4: the map in pages of at most 2,000, read as at one moment across pages. */
describe('graph page repository', () => {
  let f: KgFixture;
  let ids: string[];
  beforeAll(async () => {
    f = await kgFixture();
    const { rows } = await f.su(
      `WITH g AS (
         SELECT n, gen_random_uuid() AS item_id, gen_random_uuid() AS version_id, gen_random_uuid() AS proposal_id
           FROM generate_series(1, 2003) n),
       p AS (
         INSERT INTO proposals (proposal_id, organisation_id, kind, item_id, base_version_id, changes, reason, origin, proposer_kind, proposer_id, status, idempotency_key, request_hash)
         SELECT proposal_id, $1, 'create', item_id, NULL, '{}', 'bulk', 'person', 'user', $2, 'approved', proposal_id::text, 'h' FROM g),
       i AS (
         INSERT INTO items (item_id, organisation_id, type, current_version_id, last_reviewed_at, last_reviewed_by)
         SELECT item_id, $1, 'process', version_id, $3::timestamptz + n * interval '1 second', $2 FROM g),
       v AS (
         INSERT INTO item_versions (version_id, organisation_id, item_id, version_number, title, content, owners, sources, proposal_id, approved_by, approved_at, proposed_by, reason, review_period_days, type_version)
         SELECT version_id, $1, item_id, 1, 'Bulk ' || n, 'c', $4::jsonb, '[{"kind":"system","title":"x"}]', proposal_id, $2,
                $3::timestamptz + n * interval '1 second', $2, 'bulk', 90, 1 FROM g)
       SELECT item_id FROM g ORDER BY n`,
      [
        f.orgId('acme'),
        f.s.acme.ownerId,
        T(1),
        JSON.stringify([{ kind: 'user', ref_id: f.s.acme.ownerId }]),
      ],
    );
    ids = rows.map((r) => r.item_id as string);
    const item = (n: number): KgItem => ({ itemId: ids[n]!, versionId: '' });
    const first = await f.su(`SELECT current_version_id FROM items WHERE item_id = $1`, [ids[0]]);
    const v0 = first.rows[0]!.current_version_id as string;
    // A link from the last page back to the first, and one added after the map's moment.
    await f.link(
      'acme',
      { ...item(2002), versionId: v0 },
      { ...item(0), versionId: v0 },
      'relates-to',
      T(2),
    );
    await f.link(
      'acme',
      { ...item(2001), versionId: v0 },
      { ...item(0), versionId: v0 },
      'governs',
      T(6),
    );
    // After the moment: a new item, and a new title on a last-page item.
    await f.item('acme', { title: 'Too new', approvedAt: T(6) });
    const last = await f.su(`SELECT current_version_id FROM items WHERE item_id = $1`, [ids[2002]]);
    await f.version(
      'acme',
      { itemId: ids[2002]!, versionId: last.rows[0]!.current_version_id as string },
      { title: 'Renamed later', approvedAt: T(6) },
    );
  });
  afterAll(() => f.close());

  it('returns at most 2,000 items per page, ordered by approval time then id', async () => {
    const page = await f.inOrg('acme', (trx) => graphPage(trx, { asOf: T(5), limit: 5000 }));
    expect(GRAPH_PAGE_MAX).toBe(2000);
    expect(page.items).toHaveLength(2000);
    expect(page.items.map((i) => i.itemId)).toEqual(ids.slice(0, 2000));
    expect(page.next).not.toBeNull();
  });

  it('reads every later page as at the first page moment', async () => {
    const first = await f.inOrg('acme', (trx) => graphPage(trx, { asOf: T(5), limit: 2000 }));
    const second = await f.inOrg('acme', (trx) =>
      graphPage(trx, { asOf: T(5), limit: 2000, after: first.next! }),
    );
    expect(second.items.map((i) => i.itemId)).toEqual(ids.slice(2000));
    expect(second.items.at(-1)).toMatchObject({ title: 'Bulk 2003', type: 'process' });
    expect(second.next).toBeNull();
  });

  it('carries links between the page and earlier pages that were live at the moment', async () => {
    const first = await f.inOrg('acme', (trx) => graphPage(trx, { asOf: T(5), limit: 2000 }));
    const second = await f.inOrg('acme', (trx) =>
      graphPage(trx, { asOf: T(5), limit: 2000, after: first.next! }),
    );
    expect(second.links.map((l) => [l.fromItemId, l.toItemId, l.linkType])).toEqual([
      [ids[2002], ids[0], 'relates-to'],
    ]);
    expect(first.links).toEqual([]);
  });

  it('shows the later change when read at a later moment', async () => {
    const later = await f.inOrg('acme', (trx) =>
      graphPage(trx, {
        asOf: T(7),
        limit: 2000,
        // The 2,000th item (n = 2000) was approved 2,000 seconds after T(1).
        after: { at: new Date(T(1).getTime() + 2_000_000).toISOString(), id: ids[1999]! },
      }),
    );
    expect(later.items.map((i) => i.title)).toEqual([
      'Bulk 2001',
      'Bulk 2002',
      'Renamed later',
      'Too new',
    ]);
  });

  it("returns nothing of another organisation's graph", async () => {
    const page = await f.inOrg('globex', (trx) => graphPage(trx, { asOf: T(5), limit: 10 }));
    expect(page.items).toEqual([]);
  });
});
