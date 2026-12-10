import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshDatabase, type TestDb } from '../../test/postgres.ts';
import { seedOrganisations, type Seeded } from '../../test/fixtures.ts';
import { MIGRATIONS } from '../src/migrate.ts';

/**
 * U12 BR5.7, NFR12.22 (security design, The U8 push changes; settling R-05): migration 0020's
 * per-connection store of pending push changes, with U8's organisation policy and grants.
 */
describe('migration 0020: pending push changes', () => {
  let t: TestDb;
  let s: Seeded;

  beforeAll(async () => {
    t = await freshDatabase();
    s = await seedOrganisations(t);
    await su(
      `INSERT INTO connector_kinds (kind_id, display_name, contract_version, status, scope_kinds, credential_fields, push_mode)
       VALUES ('test-kind', 'Test kind', 1, 'available', '{channel}', '[]', 'webhook')
       ON CONFLICT DO NOTHING`,
    );
  });
  afterAll(() => t.close());

  const su = (text: string, params: unknown[] = []) => t.pool('superuser').query(text, params);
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
  const connection = (org: string) =>
    su(
      `INSERT INTO connections (organisation_id, kind_id, display_name, external_account_id)
       VALUES ($1, 'test-kind', 'Test', $2) RETURNING connection_id`,
      [org, `acct-${randomUUID()}`],
    ).then((r) => r.rows[0].connection_id as string);
  const insert = (
    org: string,
    c: string,
    externalId: string,
    type = 'upsert',
    scope: string | null = 'channel:C1',
  ) =>
    su(
      `INSERT INTO push_pending_changes (organisation_id, connection_id, external_id, change_type, scope_id, received_at)
       VALUES ($1, $2, $3, $4, $5, now())`,
      [org, c, externalId, type, scope],
    );

  it('is registered as 0020_push_changes', () => {
    expect(Object.keys(MIGRATIONS)).toContain('0020_push_changes');
    const names = Object.keys(MIGRATIONS);
    expect(names[names.indexOf('0020_push_changes') - 1]).toBe('0019_push_pending');
  });

  it('has the columns, checks, key and index of entities.md', async () => {
    const { rows } = await su(
      `SELECT column_name, data_type, is_nullable FROM information_schema.columns
        WHERE table_name = 'push_pending_changes' ORDER BY ordinal_position`,
    );
    expect(rows).toEqual([
      { column_name: 'organisation_id', data_type: 'uuid', is_nullable: 'NO' },
      { column_name: 'connection_id', data_type: 'uuid', is_nullable: 'NO' },
      { column_name: 'external_id', data_type: 'text', is_nullable: 'NO' },
      { column_name: 'change_type', data_type: 'text', is_nullable: 'NO' },
      { column_name: 'scope_id', data_type: 'text', is_nullable: 'YES' },
      { column_name: 'received_at', data_type: 'timestamp with time zone', is_nullable: 'NO' },
    ]);
    const org = s.acme.organisationId;
    const c = await connection(org);
    await insert(org, c, 'thread:C1:1765270800.000100');
    await insert(org, c, 'thread:C1:1765270800.000200', 'delete', null);
    await expect(insert(org, c, 'thread:C1:1765270800.000100')).rejects.toMatchObject({
      code: '23505',
    });
    await expect(insert(org, c, 'x', 'update')).rejects.toMatchObject({ code: '23514' });
    await expect(insert(org, c, 'y'.repeat(401))).rejects.toMatchObject({ code: '23514' });
    await expect(insert(org, c, '')).rejects.toMatchObject({ code: '23514' });
    await expect(insert(org, c, 'z', 'upsert', 's'.repeat(401))).rejects.toMatchObject({
      code: '23514',
    });
    await expect(insert(org, randomUUID(), 'w')).rejects.toMatchObject({ code: '23503' });
    const index = await su(
      `SELECT indexdef FROM pg_indexes WHERE tablename = 'push_pending_changes' AND indexdef LIKE '%(connection_id, received_at)%'`,
    );
    expect(index.rows).toHaveLength(1);
  });

  it("row-level security: a session for organisation A neither reads nor writes B's rows; ce_api has push_subscriptions' grants", async () => {
    const acme = s.acme.organisationId;
    const globex = s.globex.organisationId;
    const c = await connection(acme);
    await insert(acme, c, 'thread:C1:1765270800.000300');
    expect(
      (await asApi(globex, `SELECT 1 FROM push_pending_changes WHERE connection_id = $1`, [c]))
        .rows,
    ).toEqual([]);
    expect(
      (
        await asApi(
          globex,
          `UPDATE push_pending_changes SET change_type = 'delete' WHERE connection_id = $1`,
          [c],
        )
      ).rowCount,
    ).toBe(0);
    expect(
      (await asApi(globex, `DELETE FROM push_pending_changes WHERE connection_id = $1`, [c]))
        .rowCount,
    ).toBe(0);
    await expect(
      asApi(
        globex,
        `INSERT INTO push_pending_changes (organisation_id, connection_id, external_id, change_type, received_at) VALUES ($1, $2, 'x', 'upsert', now())`,
        [acme, c],
      ),
    ).rejects.toMatchObject({ code: '42501' });
    expect(
      (await asApi(acme, `SELECT 1 FROM push_pending_changes WHERE connection_id = $1`, [c])).rows,
    ).toHaveLength(1);
    const grants = async (table: string) =>
      (
        await su(
          `SELECT privilege_type FROM information_schema.role_table_grants
            WHERE grantee = 'ce_api' AND table_name = $1 ORDER BY privilege_type`,
          [table],
        )
      ).rows.map((r) => r.privilege_type as string);
    expect(await grants('push_pending_changes')).toEqual(await grants('push_subscriptions'));
    const worker = await su(
      `SELECT has_table_privilege('ce_worker', 'push_pending_changes', 'SELECT') AS ok`,
    );
    expect(worker.rows).toEqual([{ ok: false }]);
  });

  it('removing a connection removes its rows', async () => {
    const org = s.globex.organisationId;
    const c = await connection(org);
    await insert(org, c, 'thread:C1:1765270800.000400');
    await su(`DELETE FROM connections WHERE connection_id = $1`, [c]);
    expect(
      (await su(`SELECT 1 FROM push_pending_changes WHERE connection_id = $1`, [c])).rows,
    ).toEqual([]);
  });
});
