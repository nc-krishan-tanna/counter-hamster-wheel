import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshDatabase, type TestDb } from '../../test/postgres.ts';
import { seedOrganisations, type ItemFixture, type Seeded } from '../../test/fixtures.ts';
import { insertOneOfEachU3, U3_TABLES } from './u3-data.ts';

/** NFR14.1: every U3 table is limited to the organisation set on the connection. */
describe('U3 row-level security', () => {
  let t: TestDb;
  let s: Seeded;
  let globexItem: ItemFixture;

  beforeAll(async () => {
    t = await freshDatabase();
    s = await seedOrganisations(t);
    await insertOneOfEachU3(t, s.acme);
    globexItem = await insertOneOfEachU3(t, s.globex);
  });
  afterAll(() => t.close());

  async function asApi(organisationId: string, text: string, params: unknown[] = []) {
    const client = await t.pool('ce_api').connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.organisation_id', $1, true)", [organisationId]);
      return await client.query(text, params);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  }

  it.each(U3_TABLES)('%s has row-level security on', async (table) => {
    const { rows } = await t
      .pool('superuser')
      .query('SELECT rowsecurity FROM pg_tables WHERE schemaname = $1 AND tablename = $2', [
        'public',
        table,
      ]);
    expect(rows).toEqual([{ rowsecurity: true }]);
  });

  it.each(U3_TABLES)('%s returns no row of organisation B to A', async (table) => {
    const { rows } = await asApi(s.acme.organisationId, `SELECT organisation_id FROM ${table}`);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.organisation_id === s.acme.organisationId)).toBe(true);
  });

  it('returns nothing from any U3 table with no organisation set', async () => {
    for (const table of U3_TABLES) {
      const { rows } = await t.pool('ce_api').query(`SELECT 1 FROM ${table}`);
      expect(rows, table).toEqual([]);
    }
  });

  it("refuses an ownership change or confirmation on B's item while A is set", async () => {
    await expect(
      asApi(
        s.acme.organisationId,
        `INSERT INTO ownership_changes (organisation_id, item_id, removed_owner, reason, became_unowned) VALUES ($1, $2, $3, 'owner-deactivated', false)`,
        [s.globex.organisationId, globexItem.itemId, s.globex.ownerId],
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      asApi(
        s.acme.organisationId,
        `INSERT INTO item_types (organisation_id, type_key, version, name, built_in, fields, proposal_id, approved_by, approved_at) VALUES ($1, 'x-type', 1, 'X', false, '[]', $2, $3, now())`,
        [s.globex.organisationId, randomUUID(), s.globex.ownerId],
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it("refuses an acme row pointing at globex's item (composite keys)", async () => {
    await expect(
      t
        .pool('ce_migrate')
        .query(
          `INSERT INTO review_confirmations (organisation_id, item_id, version_id, confirmed_by) VALUES ($1, $2, $3, $4)`,
          [s.acme.organisationId, globexItem.itemId, globexItem.versionId, s.acme.ownerId],
        ),
    ).rejects.toMatchObject({ code: '23503' });
  });
});
