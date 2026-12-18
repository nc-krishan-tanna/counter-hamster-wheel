import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshDatabase, type TestDb } from '../../test/postgres.ts';
import { seedOrganisations, type Seeded } from '../../test/fixtures.ts';
import { insertOneOfEach, insertOperator, U2_ORGANISATION_TABLES } from './u2-data.ts';

const INSERT_ONLY = ['admin_activity', 'organisation_status_changes', 'support_access_entries'];
const SYSTEM_FUNCTIONS = [
  'active_organisations',
  // U16 (BR5.2): the chatbot's key lookup by organisation address.
  'chat_links_for_address',
  'email_in_use_elsewhere',
  // U7 (NFR13.2): the missed-run count behind the overdue gauge.
  'freshness_overdue_organisations',
  'organisation_for_chat_workspace',
  'support_session_check',
  'workspace_linked_elsewhere',
];

/** NFR9.1 insert-only records; NFR14.2 the ce_system role's exact rights. */
describe('U2 grants', () => {
  let t: TestDb;
  let s: Seeded;
  beforeAll(async () => {
    t = await freshDatabase();
    s = await seedOrganisations(t);
    await insertOneOfEach(t, s.acme, await insertOperator(t));
  });
  afterAll(() => t.close());

  async function asApi(statement: string) {
    const client = await t.pool('ce_api').connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.organisation_id', $1, true)", [
        s.acme.organisationId,
      ]);
      return await client.query(statement);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  }

  it.each(
    INSERT_ONLY.flatMap((table) => [
      `UPDATE ${table} SET organisation_id = organisation_id`,
      `DELETE FROM ${table}`,
    ]),
  )('ce_api: %s is permission denied', async (statement) => {
    await expect(asApi(statement)).rejects.toMatchObject({ code: '42501' });
  });

  it.each(INSERT_ONLY)(
    'the trigger refuses changes to %s even for a role given the grant',
    async (table) => {
      const client = await t.pool('superuser').connect();
      try {
        await client.query('BEGIN');
        await client.query(`GRANT UPDATE, DELETE ON ${table} TO ce_api`);
        await client.query('SET LOCAL ROLE ce_api');
        await client.query("SELECT set_config('app.organisation_id', $1, true)", [
          s.acme.organisationId,
        ]);
        await expect(client.query(`DELETE FROM ${table}`)).rejects.toMatchObject({
          message: expect.stringContaining('insert-only'),
        });
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
    },
  );

  it('ce_api may insert and read the insert-only records', async () => {
    const res = await asApi(
      `INSERT INTO admin_activity (organisation_id, actor_id, action, subject_ref) VALUES ('${s.acme.organisationId}', '${s.acme.ownerId}', 'settings-change', 'settings') RETURNING entry_id`,
    );
    expect(res.rows).toHaveLength(1);
  });

  it('ce_system can execute exactly the Tenancy functions', async () => {
    const { rows } = await t.pool('superuser').query(
      `SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND has_function_privilege('ce_system', p.oid, 'EXECUTE')
        ORDER BY 1`,
    );
    expect(rows.map((r) => r.proname)).toEqual(SYSTEM_FUNCTIONS);
    // pg-boss's own functions are out of reach too: no use of its schema.
    const usage = await t
      .pool('superuser')
      .query("SELECT has_schema_privilege('ce_system', 'pgboss', 'USAGE') AS u");
    expect(usage.rows).toEqual([{ u: false }]);
  });

  it('only ce_system (not ce_api, ce_worker or PUBLIC) can execute them, and ce_migrate owns them', async () => {
    const { rows } = await t.pool('superuser').query(
      `SELECT p.proname, pg_get_userbyid(p.proowner) AS owner, p.prosecdef,
              has_function_privilege('ce_api', p.oid, 'EXECUTE') AS api,
              has_function_privilege('ce_worker', p.oid, 'EXECUTE') AS worker
         FROM pg_proc p WHERE p.proname = ANY($1) ORDER BY 1`,
      [SYSTEM_FUNCTIONS],
    );
    expect(rows).toEqual(
      SYSTEM_FUNCTIONS.map((proname) => ({
        proname,
        owner: 'ce_migrate',
        prosecdef: true,
        api: false,
        worker: false,
      })),
    );
  });

  it('ce_system can select no table directly', async () => {
    const { rows } = await t.pool('superuser').query(
      `SELECT tablename FROM pg_tables WHERE schemaname IN ('public', 'pgboss')
          AND has_table_privilege('ce_system', schemaname || '.' || quote_ident(tablename), 'SELECT')`,
    );
    expect(rows).toEqual([]);
  });

  it('ce_worker cannot read any U2 table', async () => {
    for (const table of [
      ...U2_ORGANISATION_TABLES,
      'rate_limit_counters',
      'operator_user',
      'operator_two_factor',
    ]) {
      await expect(
        t.pool('ce_worker').query(`SELECT 1 FROM ${table}`),
        table,
      ).rejects.toMatchObject({
        code: '42501',
      });
    }
  });
});
