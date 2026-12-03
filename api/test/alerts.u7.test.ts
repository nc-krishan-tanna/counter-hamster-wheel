import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAlerts } from '../src/alerts.ts';
import { createApiMetrics } from '../src/metrics.ts';
import { u7Fixture, type U7Fixture } from './notifications/setup.ts';

/** Monitoring design: the `freshness_check_overdue` line of `/alerts` (infrastructure Q2). */
describe('freshness_check_overdue alert', () => {
  let f: U7Fixture;
  let migratedAt: Date;
  let acmeCreatedAt: Date;

  beforeAll(async () => {
    f = await u7Fixture();
    acmeCreatedAt = (
      await f.su(`SELECT created_at FROM organisations WHERE organisation_id = $1`, [
        f.orgId('acme'),
      ])
    ).rows[0]?.created_at as Date;
    migratedAt = (
      await f.su(
        `SELECT timestamp FROM kysely_migration WHERE name = '0017_notifications_freshness'`,
      )
    ).rows[0]?.timestamp as Date;
  });
  afterAll(async () => {
    await f.su(
      `UPDATE kysely_migration SET timestamp = $1 WHERE name = '0017_notifications_freshness'`,
      [migratedAt],
    );
    await f.su(`UPDATE organisations SET created_at = $2 WHERE organisation_id = $1`, [
      f.orgId('acme'),
      acmeCreatedAt,
    ]);
    await f.close();
  });

  const line = async (sys: U7Fixture['db']) =>
    (await createAlerts(createApiMetrics({ sys, log: () => undefined })).report())
      .split('\n')
      .find((l) => l.startsWith('freshness_check_overdue')) ?? '';

  it('is ok at 0 (within 26 hours of the migration nothing counts)', async () => {
    await f.su(
      `UPDATE kysely_migration SET timestamp = now() WHERE name = '0017_notifications_freshness'`,
    );
    expect(await line(f.sys)).toBe('freshness_check_overdue P2 ok 0');
  });

  it('fires above 0', async () => {
    await f.su(
      `UPDATE kysely_migration SET timestamp = now() - interval '3 days' WHERE name = '0017_notifications_freshness'`,
    );
    await f.su(`DELETE FROM freshness_runs`);
    await f.su(
      `UPDATE organisations SET created_at = now() - interval '30 days' WHERE organisation_id = $1`,
      [f.orgId('acme')],
    );
    const n = (await f.su(`SELECT freshness_overdue_organisations() AS n`)).rows[0]?.n as number;
    expect(n).toBeGreaterThan(0);
    expect(await line(f.sys)).toBe(`freshness_check_overdue P2 firing ${n}`);
  });

  it('fires when sys exists but the gauge has no sample', async () => {
    // The api's own role may not call the system function, so the read fails.
    expect(await line(f.db)).toBe('freshness_check_overdue P2 firing 0');
  });

  it('is not reported without sys', async () => {
    expect(await createAlerts(createApiMetrics()).report()).not.toContain(
      'freshness_check_overdue',
    );
  });
});
