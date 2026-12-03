import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAlerts } from '../../src/alerts.ts';
import {
  handleUserDeactivated,
  refreshKnowledgeGraphGauges,
} from '../../src/knowledge-graph/index.ts';
import type { Notify } from '../../src/deps.ts';
import { createApiMetrics } from '../../src/metrics.ts';
import { u3Api, type U3Api } from './u3-harness.ts';

/** This test counts owners removed; the notices themselves are U7's tests. */
const noInboxYet: Notify = { notify: async () => undefined };

/** NFR13.1 to NFR13.4: U3's histograms, counters, gauges and alerts. */
describe('U3 metrics and alerts', () => {
  let f: U3Api;
  const metricsText = async () => (await f.call({ url: '/metrics' })).body;
  const value = (text: string, line: RegExp) => Number(text.match(line)?.[1] ?? NaN);

  beforeAll(async () => {
    f = await u3Api();
  });
  afterAll(() => f.close());

  it('times applying, searching, reading and paging the map', async () => {
    const item = await f.create('acme', { title: 'Timed' });
    await f.get('acme', '/v1/query/search?q=timed');
    await f.get('acme', `/v1/items/${item.itemId}`);
    await f.get('acme', '/v1/graph');
    const text = await metricsText();
    for (const name of ['apply', 'search', 'item_read', 'graph_page'])
      expect(
        value(text, new RegExp(`^ce_kg_${name}_seconds_count (\\d+)`, 'm')),
        name,
      ).toBeGreaterThan(0);
  });

  it('counts out-of-date refusals and archived items', async () => {
    const item = await f.create('acme', { title: 'Counted' });
    const base = (await f.get('acme', `/v1/items/${item.itemId}`)).json().version.versionId;
    const a = await f.propose('acme', {
      kind: 'change',
      itemId: item.itemId,
      baseVersionId: base,
      reason: 'a',
      changes: { title: 'A' },
    });
    const b = await f.propose('acme', {
      kind: 'change',
      itemId: item.itemId,
      baseVersionId: base,
      reason: 'b',
      changes: { status: 'archived' },
    });
    expect((await f.decide('acme', a.proposalId)).statusCode).toBe(201);
    expect((await f.decide('acme', b.proposalId)).statusCode).toBe(409);
    await f.change('acme', item.itemId, { status: 'archived' });
    const text = await metricsText();
    expect(value(text, /^ce_kg_out_of_date_total (\d+)/m)).toBe(1);
    expect(value(text, /^ce_kg_archived_total (\d+)/m)).toBe(1);
  });

  it('counts owners removed on deactivation and refreshes the per-organisation gauges', async () => {
    const item = await f.create('acme', { title: 'Orphan soon' });
    await f.change('acme', item.itemId, {
      owners: [{ kind: 'user', ref_id: f.s.acme.contributorId }],
    });
    await f.t
      .pool('superuser')
      .query(`UPDATE "user" SET status = 'deactivated' WHERE id = $1`, [f.s.acme.contributorId]);
    await handleUserDeactivated(
      { db: f.db, notify: noInboxYet },
      { organisationId: f.s.acme.organisationId, payload: { userId: f.s.acme.contributorId } },
    );
    await f.t
      .pool('superuser')
      .query(`UPDATE items SET last_reviewed_at = now() - interval '400 days' WHERE item_id = $1`, [
        item.itemId,
      ]);
    const counts = await refreshKnowledgeGraphGauges(f.db, [f.s.acme.organisationId]);
    expect(counts[f.s.acme.organisationId]).toEqual({ unowned: 1, stale: 1 });
    const text = await metricsText();
    expect(value(text, /^ce_kg_owner_removed_total (\d+)/m)).toBe(1);
    const org = f.s.acme.organisationId;
    expect(
      value(text, new RegExp(`^ce_kg_unowned_items\\{organisation_id="${org}"\\} (\\d+)`, 'm')),
    ).toBe(1);
    expect(
      value(text, new RegExp(`^ce_kg_stale_items\\{organisation_id="${org}"\\} (\\d+)`, 'm')),
    ).toBe(1);
  });

  it('reports the three U3 alerts through /alerts, firing above their thresholds', async () => {
    const metrics = createApiMetrics();
    let now = 0;
    const alerts = createAlerts(metrics, { now: () => now });
    await alerts.sample();
    let report = await alerts.report();
    for (const name of ['kg_search_slow P2 ok', 'kg_apply_slow P2 ok', 'kg_map_slow P2 ok'])
      expect(report).toContain(name);
    for (let i = 0; i < 100; i += 1) {
      metrics.kgSearch.observe(0.9);
      metrics.kgApply.observe(0.45);
      metrics.kgGraphPage.observe(0.3);
    }
    now += 15 * 60_000;
    await alerts.sample();
    report = await alerts.report();
    expect(report).toMatch(/^kg_search_slow P2 firing/m);
    expect(report).toMatch(/^kg_apply_slow P2 firing/m);
    expect(report).toMatch(/^kg_map_slow P2 ok/m);
  });
});
