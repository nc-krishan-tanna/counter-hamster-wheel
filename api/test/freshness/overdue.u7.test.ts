import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApiMetrics } from '../../src/metrics.ts';
import { u7Fixture, type U7Fixture } from '../notifications/setup.ts';

const GAUGE = 'ce_freshness_check_overdue_organisations';

/** NFR13.2 (observability design): the overdue gauge, read through the system role at scrape. */
describe('freshness overdue gauge', () => {
  let f: U7Fixture;
  let migratedAt: Date;
  let createdAt: Map<string, Date>;

  beforeAll(async () => {
    f = await u7Fixture();
    migratedAt = (
      await f.su(
        `SELECT timestamp FROM kysely_migration WHERE name = '0017_notifications_freshness'`,
      )
    ).rows[0]?.timestamp as Date;
    createdAt = new Map(
      (await f.su(`SELECT organisation_id, created_at FROM organisations`)).rows.map((r) => [
        r.organisation_id as string,
        r.created_at as Date,
      ]),
    );
  });
  afterAll(async () => {
    await f.su(
      `UPDATE kysely_migration SET timestamp = $1 WHERE name = '0017_notifications_freshness'`,
      [migratedAt],
    );
    for (const [id, at] of createdAt)
      await f.su(`UPDATE organisations SET created_at = $2 WHERE organisation_id = $1`, [id, at]);
    await f.close();
  });
  beforeEach(() => f.reset());

  const sample = async (metrics: ReturnType<typeof createApiMetrics>) =>
    (await metrics.registry.getSingleMetric(GAUGE)?.get())?.values ?? [];

  it("reports the system function's count at scrape time", async () => {
    await f.su(
      `UPDATE kysely_migration SET timestamp = now() - interval '3 days' WHERE name = '0017_notifications_freshness'`,
    );
    await f.su(`UPDATE organisations SET created_at = now() - interval '30 days'`);
    const metrics = createApiMetrics({ sys: f.sys, log: () => undefined });
    const before = (await sample(metrics))[0]?.value ?? -1;
    expect(before).toBeGreaterThanOrEqual(2);
    await f.su(
      `INSERT INTO freshness_runs (organisation_id, run_date, attempt, finished_at, complete) VALUES ($1, current_date, 'first', now(), true)`,
      [f.orgId('acme')],
    );
    expect((await sample(metrics))[0]?.value).toBe(before - 1);
  });

  it('is not registered without sys', () => {
    expect(createApiMetrics().registry.getSingleMetric(GAUGE)).toBeUndefined();
  });

  it('on a read error logs the error code and reports no sample', async () => {
    const logs: Record<string, unknown>[] = [];
    // The api's own role may not call the system function: permission denied.
    const metrics = createApiMetrics({ sys: f.db, log: (line) => void logs.push(line) });
    expect(await sample(metrics)).toEqual([]);
    expect(logs).toEqual([expect.objectContaining({ errCode: '42501' })]);
  });
});
