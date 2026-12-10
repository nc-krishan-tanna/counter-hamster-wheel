import { randomUUID } from 'node:crypto';
import PgBoss from 'pg-boss';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshDatabase, type TestDb } from '../../test/postgres.ts';
import { seedOrganisations, type Seeded } from '../../test/fixtures.ts';
import { MIGRATIONS } from '../src/migrate.ts';
import { JOB_TYPES, QUEUE_OPTIONS } from '../src/queues.ts';

/**
 * U13 BR6.1, NFR12.27, NFR14.7 (security design, Isolation; run lifecycle): migration 0021's
 * `export_imports` table with U8's organisation policy and grants, its foreign keys, checks and
 * indexes; the `export` sync trigger; and the two export job types with their queue options.
 */
describe('migration 0021: export imports', () => {
  let t: TestDb;
  let s: Seeded;

  beforeAll(async () => {
    t = await freshDatabase();
    s = await seedOrganisations(t);
    await su(
      `INSERT INTO connector_kinds (kind_id, display_name, contract_version, status, scope_kinds, credential_fields, push_mode)
       VALUES ('test-kind', 'Test kind', 1, 'available', '{project}', '[]', 'none')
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
       VALUES ($1, 'test-kind', 'Test', NULL) RETURNING connection_id`,
      [org],
    ).then((r) => r.rows[0].connection_id as string);
  const insert = (
    org: string,
    c: string,
    o: { size?: number; status?: string; by?: string } = {},
  ) =>
    su(
      `INSERT INTO export_imports (id, organisation_id, connection_id, uploaded_by, size_bytes, status)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [randomUUID(), org, c, o.by ?? 'person-generated', o.size ?? 1024, o.status ?? 'scanning'],
    ).then((r) => r.rows[0].id as string);

  it('is registered as 0021_export_imports, right after 0020_push_changes', () => {
    const names = Object.keys(MIGRATIONS);
    expect(names[names.indexOf('0021_export_imports') - 1]).toBe('0020_push_changes');
  });

  it('has the columns, defaults and checks of the plan', async () => {
    const { rows } = await su(
      `SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns
        WHERE table_name = 'export_imports' ORDER BY ordinal_position`,
    );
    expect(rows.map((r) => [r.column_name, r.data_type, r.is_nullable])).toEqual([
      ['id', 'uuid', 'NO'],
      ['organisation_id', 'uuid', 'NO'],
      ['connection_id', 'uuid', 'NO'],
      ['uploaded_by', 'text', 'NO'],
      ['object_key', 'text', 'YES'],
      ['size_bytes', 'bigint', 'NO'],
      ['status', 'text', 'NO'],
      ['projects_found', 'jsonb', 'YES'],
      ['projects_chosen', 'jsonb', 'YES'],
      ['counts', 'jsonb', 'YES'],
      ['problems', 'jsonb', 'YES'],
      ['sync_run_id', 'uuid', 'YES'],
      ['refused_reason', 'text', 'YES'],
      ['created_at', 'timestamp with time zone', 'NO'],
      ['finished_at', 'timestamp with time zone', 'YES'],
      ['updated_at', 'timestamp with time zone', 'NO'],
    ]);
    expect(rows.find((r) => r.column_name === 'status')?.column_default).toContain('scanning');
    const org = s.acme.organisationId;
    const c = await connection(org);
    for (const status of ['scanning', 'choosing', 'importing', 'done', 'refused', 'failed'])
      await insert(org, c, { status });
    await expect(insert(org, c, { status: 'paused' })).rejects.toMatchObject({ code: '23514' });
    await insert(org, c, { size: 209_715_200 });
    await expect(insert(org, c, { size: 209_715_201 })).rejects.toMatchObject({ code: '23514' });
    await expect(insert(org, c, { size: 0 })).rejects.toMatchObject({ code: '23514' });
    await expect(insert(org, randomUUID())).rejects.toMatchObject({ code: '23503' });
    const run = (
      await su(
        `INSERT INTO sync_runs (organisation_id, connection_id, trigger) VALUES ($1, $2, 'export') RETURNING sync_run_id`,
        [org, c],
      )
    ).rows[0].sync_run_id as string;
    const id = await insert(org, c);
    await su(`UPDATE export_imports SET sync_run_id = $2 WHERE id = $1`, [id, run]);
    await su(`DELETE FROM sync_runs WHERE sync_run_id = $1`, [run]);
    expect((await su(`SELECT sync_run_id FROM export_imports WHERE id = $1`, [id])).rows).toEqual([
      { sync_run_id: null },
    ]);
    const indexes = (
      await su(`SELECT indexdef FROM pg_indexes WHERE tablename = 'export_imports'`)
    ).rows.map((r) => r.indexdef as string);
    expect(indexes.some((d) => d.includes('(connection_id, status)'))).toBe(true);
    expect(indexes.some((d) => d.includes('(uploaded_by, status)'))).toBe(true);
  });

  it("row-level security: organisation A neither reads nor writes B's rows; ce_api has sync_runs' grants", async () => {
    const acme = s.acme.organisationId;
    const globex = s.globex.organisationId;
    const c = await connection(acme);
    const id = await insert(acme, c);
    expect((await asApi(globex, `SELECT 1 FROM export_imports WHERE id = $1`, [id])).rows).toEqual(
      [],
    );
    expect(
      (await asApi(globex, `UPDATE export_imports SET status = 'failed' WHERE id = $1`, [id]))
        .rowCount,
    ).toBe(0);
    await expect(
      asApi(
        globex,
        `INSERT INTO export_imports (id, organisation_id, connection_id, uploaded_by, size_bytes) VALUES ($1, $2, $3, 'x', 1)`,
        [randomUUID(), acme, c],
      ),
    ).rejects.toMatchObject({ code: '42501' });
    expect(
      (await asApi(acme, `SELECT 1 FROM export_imports WHERE id = $1`, [id])).rows,
    ).toHaveLength(1);
    const grants = async (table: string) =>
      (
        await su(
          `SELECT privilege_type FROM information_schema.role_table_grants
            WHERE grantee = 'ce_api' AND table_name = $1 ORDER BY privilege_type`,
          [table],
        )
      ).rows.map((r) => r.privilege_type as string);
    expect(await grants('export_imports')).toEqual(await grants('sync_runs'));
    const worker = await su(
      `SELECT has_table_privilege('ce_worker', 'export_imports', 'SELECT') AS ok`,
    );
    expect(worker.rows).toEqual([{ ok: false }]);
  });

  it('removing a connection removes its imports', async () => {
    const org = s.globex.organisationId;
    const c = await connection(org);
    await insert(org, c);
    await su(`DELETE FROM connections WHERE connection_id = $1`, [c]);
    expect((await su(`SELECT 1 FROM export_imports WHERE connection_id = $1`, [c])).rows).toEqual(
      [],
    );
  });

  it('accepts the export trigger on sync runs and the run guard', async () => {
    const org = s.acme.organisationId;
    const c = await connection(org);
    await su(`UPDATE connections SET sync_trigger = 'export' WHERE connection_id = $1`, [c]);
    await expect(
      su(`UPDATE connections SET sync_trigger = 'sideways' WHERE connection_id = $1`, [c]),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('creates export.scan and export.import with their expiry and retry options', async () => {
    expect(JOB_TYPES).toEqual(expect.arrayContaining(['export.scan', 'export.import']));
    expect(QUEUE_OPTIONS['export.import']).toEqual({ expireInSeconds: 9_000, retryLimit: 0 });
    expect(QUEUE_OPTIONS['export.scan']).toEqual({ expireInSeconds: 1_800, retryLimit: 2 });
    const boss = new PgBoss({ connectionString: t.url('superuser'), schema: 'pgboss' });
    await boss.start();
    try {
      const imports = await boss.getQueue('export.import');
      const scans = await boss.getQueue('export.scan');
      expect(imports).toMatchObject({ retryLimit: 0, expireInSeconds: 9_000 });
      expect(scans).toMatchObject({ retryLimit: 2, expireInSeconds: 1_800 });
      expect(await boss.getQueue('export.import.dead')).toBeTruthy();
    } finally {
      await boss.stop({ graceful: false, wait: true });
    }
  });
});
