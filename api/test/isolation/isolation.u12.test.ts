import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshDatabase, type TestDb } from '../../../test/postgres.ts';
import { seedOrganisations, type Seeded } from '../../../test/fixtures.ts';

/**
 * NFR14.1, R-05 (U12 security design, The U8 push changes): a session for organisation B
 * (Globex) neither reads nor changes organisation A's (Acme) pending push changes. The test name
 * is literal: scripts/check-isolation.ts reads it from this file's text (NFR14.3).
 */
describe('U12 organisations kept apart', () => {
  let t: TestDb;
  let s: Seeded;

  beforeAll(async () => {
    t = await freshDatabase();
    s = await seedOrganisations(t);
    const su = (text: string, params: unknown[] = []) => t.pool('superuser').query(text, params);
    await su(
      `INSERT INTO connector_kinds (kind_id, display_name, contract_version, status, scope_kinds, credential_fields, push_mode)
       VALUES ('test-kind', 'Test kind', 1, 'available', '{channel}', '[]', 'webhook') ON CONFLICT DO NOTHING`,
    );
    const c = (
      await su(
        `INSERT INTO connections (organisation_id, kind_id, display_name, external_account_id)
         VALUES ($1, 'test-kind', 'Test', $2) RETURNING connection_id`,
        [s.acme.organisationId, `acct-${randomUUID()}`],
      )
    ).rows[0].connection_id as string;
    await su(
      `INSERT INTO push_pending_changes (organisation_id, connection_id, external_id, change_type, scope_id, received_at)
       VALUES ($1, $2, 'thread:C0GENERAL1:1765270800.000100', 'upsert', 'channel:C0GENERAL1', now())`,
      [s.acme.organisationId, c],
    );
  });
  afterAll(() => t.close());

  it('isolation: table push_pending_changes', async () => {
    const table = 'push_pending_changes';
    const acme = s.acme.organisationId;
    const client = await t.pool('ce_api').connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.organisation_id', $1, true)", [
        s.globex.organisationId,
      ]);
      const ofA = `WHERE organisation_id = '${acme}'`;
      expect((await client.query(`SELECT 1 FROM ${table} ${ofA}`)).rows).toEqual([]);
      expect(
        (await client.query(`UPDATE ${table} SET organisation_id = organisation_id ${ofA}`))
          .rowCount,
      ).toBe(0);
      expect((await client.query(`DELETE FROM ${table} ${ofA}`)).rowCount).toBe(0);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
    // A's row is really there, so the empty read above is the policy at work.
    const { rows } = await t
      .pool('superuser')
      .query(`SELECT count(*)::int AS n FROM ${table} WHERE organisation_id = $1`, [acme]);
    expect(rows[0]!.n).toBe(1);
  });
});
