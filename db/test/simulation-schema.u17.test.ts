import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshDatabase, type TestDb } from '../../test/postgres.ts';
import { seedOrganisations, type Seeded } from '../../test/fixtures.ts';

/** U17 entities.md SandboxSession and ScenarioRun, BR1.3, BR2.5, NFR14.1: the two simulation tables. */
describe('U17 simulation tables', () => {
  let t: TestDb;
  let s: Seeded;
  const sandboxId = randomUUID();
  const runId = randomUUID();

  beforeAll(async () => {
    t = await freshDatabase();
    s = await seedOrganisations(t);
    const migrate = t.pool('ce_migrate');
    await migrate.query(
      `INSERT INTO sandbox_sessions (sandbox_id, organisation_id, user_id, actor_role, changes, assessment, expires_at)
       VALUES ($1, $2, $3, 'contributor', '[]', '{}', now() + interval '24 hours')`,
      [sandboxId, s.acme.organisationId, s.acme.contributorId],
    );
    await migrate.query(
      `INSERT INTO scenario_runs (scenario_run_id, sandbox_id, organisation_id, process_item_id, prompt, status, citations)
       VALUES ($1, $2, $3, $4, 'What happens?', 'unavailable', '[]')`,
      [runId, sandboxId, s.acme.organisationId, randomUUID()],
    );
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

  it.each(['sandbox_sessions', 'scenario_runs'])(
    '%s exists with row-level security on',
    async (table) => {
      const { rows } = await t
        .pool('superuser')
        .query(`SELECT rowsecurity FROM pg_tables WHERE schemaname = 'public' AND tablename = $1`, [
          table,
        ]);
      expect(rows).toEqual([{ rowsecurity: true }]);
    },
  );

  it.each(['sandbox_sessions', 'scenario_runs'])(
    "hides A's %s rows from organisation B and refuses B's write and delete",
    async (table) => {
      const a = s.acme.organisationId;
      const b = s.globex.organisationId;
      expect((await asRole('ce_api', a, `SELECT 1 FROM ${table}`)).rowCount).toBe(1);
      expect((await asRole('ce_api', b, `SELECT 1 FROM ${table}`)).rows).toEqual([]);
      expect((await asRole('ce_api', b, `DELETE FROM ${table}`)).rowCount).toBe(0);
      const column = table === 'sandbox_sessions' ? 'last_used_at' : 'ran_at';
      expect((await asRole('ce_api', b, `UPDATE ${table} SET ${column} = now()`)).rowCount).toBe(0);
    },
  );

  it('refuses organisation B inserting a row for A', async () => {
    await expect(
      asRole(
        'ce_api',
        s.globex.organisationId,
        `INSERT INTO sandbox_sessions (sandbox_id, organisation_id, user_id, actor_role, changes, assessment, expires_at)
         VALUES ($1, $2, $3, 'admin', '[]', '{}', now())`,
        [randomUUID(), s.acme.organisationId, s.acme.contributorId],
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('gives ce_worker no access to either table', async () => {
    for (const table of ['sandbox_sessions', 'scenario_runs'])
      await expect(
        asRole('ce_worker', s.acme.organisationId, `SELECT 1 FROM ${table}`),
      ).rejects.toMatchObject({ code: '42501' });
  });

  it('deletes a sandbox with its scenario runs', async () => {
    const client = await t.pool('ce_api').connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.organisation_id', $1, true)", [
        s.acme.organisationId,
      ]);
      const before = await client.query('SELECT count(*)::int AS n FROM scenario_runs');
      expect(before.rows[0].n).toBe(1);
      await client.query('DELETE FROM sandbox_sessions WHERE sandbox_id = $1', [sandboxId]);
      const left = await client.query('SELECT count(*)::int AS n FROM scenario_runs');
      expect(left.rows[0].n).toBe(0);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('refuses a role outside contributor, approver and admin, and a status outside the two', async () => {
    await expect(
      t.pool('ce_migrate').query(
        `INSERT INTO sandbox_sessions (sandbox_id, organisation_id, user_id, actor_role, changes, assessment, expires_at)
         VALUES ($1, $2, $3, 'reader', '[]', '{}', now())`,
        [randomUUID(), s.acme.organisationId, s.acme.contributorId],
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      t.pool('ce_migrate').query(
        `INSERT INTO scenario_runs (sandbox_id, organisation_id, process_item_id, prompt, status, citations)
         VALUES ($1, $2, $3, 'p', 'half-done', '[]')`,
        [sandboxId, s.acme.organisationId, randomUUID()],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('has an index on expires_at for the expiry sweep', async () => {
    const { rows } = await t
      .pool('superuser')
      .query(`SELECT indexdef FROM pg_indexes WHERE tablename = 'sandbox_sessions'`);
    expect(rows.some((r: { indexdef: string }) => /\(expires_at\)/.test(r.indexdef))).toBe(true);
  });
});
