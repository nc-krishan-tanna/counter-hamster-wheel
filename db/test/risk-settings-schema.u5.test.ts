import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshDatabase, type TestDb } from '../../test/postgres.ts';
import { seedOrganisations, type Seeded } from '../../test/fixtures.ts';

/** U5 entities.md RiskSettings, BR3.2 to BR3.5, NFR14.1: the risk_settings table. */
describe('U5 risk_settings table', () => {
  let t: TestDb;
  let s: Seeded;

  beforeAll(async () => {
    t = await freshDatabase();
    s = await seedOrganisations(t);
    await t
      .pool('ce_migrate')
      .query(`INSERT INTO risk_settings (organisation_id) VALUES ($1)`, [s.acme.organisationId]);
  });
  afterAll(() => t.close());

  async function asRole(
    role: 'ce_api' | 'ce_worker',
    organisationId: string,
    text: string,
    params: unknown[] = [],
  ) {
    const client = await t.pool(role).connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.organisation_id', $1, true)", [organisationId]);
      return await client.query(text, params);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  }

  it('exists with row-level security on', async () => {
    const { rows } = await t
      .pool('superuser')
      .query(`SELECT rowsecurity FROM pg_tables WHERE schemaname = 'public' AND tablename = $1`, [
        'risk_settings',
      ]);
    expect(rows).toEqual([{ rowsecurity: true }]);
  });

  it('starts a row with the defaults (5, 15, the three and two built-in types)', async () => {
    const { rows } = await asRole(
      'ce_api',
      s.acme.organisationId,
      `SELECT medium_affected_count, high_affected_count, medium_types, high_contradiction_types, updated_by, updated_at FROM risk_settings`,
    );
    expect(rows).toEqual([
      {
        medium_affected_count: 5,
        high_affected_count: 15,
        medium_types: ['business-rule-or-policy', 'decision', 'context'],
        high_contradiction_types: ['business-rule-or-policy', 'decision'],
        updated_by: null,
        updated_at: null,
      },
    ]);
  });

  it("hides A's row from organisation B as ce_api, and B cannot write or change it", async () => {
    expect(
      (await asRole('ce_api', s.globex.organisationId, 'SELECT 1 FROM risk_settings')).rows,
    ).toEqual([]);
    const updated = await asRole(
      'ce_api',
      s.globex.organisationId,
      `UPDATE risk_settings SET medium_affected_count = 99, high_affected_count = 100 WHERE organisation_id = $1`,
      [s.acme.organisationId],
    );
    expect(updated.rowCount).toBe(0);
    await expect(
      asRole(
        'ce_api',
        s.globex.organisationId,
        `INSERT INTO risk_settings (organisation_id) VALUES ($1)`,
        [s.acme.organisationId],
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('gives ce_worker no access', async () => {
    await expect(
      asRole('ce_worker', s.acme.organisationId, 'SELECT 1 FROM risk_settings'),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('refuses high_affected_count not above medium_affected_count, and a count below 1', async () => {
    const set = (medium: number, high: number) =>
      t
        .pool('ce_migrate')
        .query(
          `UPDATE risk_settings SET medium_affected_count = $1, high_affected_count = $2 WHERE organisation_id = $3`,
          [medium, high, s.acme.organisationId],
        );
    await expect(set(5, 5)).rejects.toMatchObject({ code: '23514' });
    await expect(set(0, 3)).rejects.toMatchObject({ code: '23514' });
    await expect(set(2, 3)).resolves.toMatchObject({ rowCount: 1 });
  });

  it('keeps one row per organisation', async () => {
    await expect(
      t
        .pool('ce_migrate')
        .query(`INSERT INTO risk_settings (organisation_id) VALUES ($1)`, [s.acme.organisationId]),
    ).rejects.toMatchObject({ code: '23505' });
  });

  it('accepts risk-settings.saved in the Admin activity record', async () => {
    await expect(
      t
        .pool('ce_migrate')
        .query(
          `INSERT INTO admin_activity (organisation_id, actor_id, action, subject_ref) VALUES ($1, $2, 'risk-settings.saved', 'risk-settings')`,
          [s.acme.organisationId, s.acme.ownerId],
        ),
    ).resolves.toMatchObject({ rowCount: 1 });
  });
});
