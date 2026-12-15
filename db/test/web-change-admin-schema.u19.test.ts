import { randomUUID } from 'node:crypto';
import { Kysely, PostgresDialect } from 'kysely';
import { Migrator } from 'kysely/migration';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshDatabase, type TestDb } from '../../test/postgres.ts';
import { seedEnv, seedOrganisations, type Seeded } from '../../test/fixtures.ts';
import { createAuth } from '../src/auth.ts';
import { applyGrants } from '../src/grants.ts';
import { MIGRATIONS } from '../src/migrate.ts';
import { setupJobQueue } from '../src/queues.ts';
import type { Database } from '../src/schema.ts';
import { runSeed } from '../src/seed.ts';

/** As ce_api or ce_worker inside one organisation's transaction, rolled back afterwards. */
async function asRole(
  t: TestDb,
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

/** U19 infrastructure specification, Database migration (CC7, CC8, CC5, CC12; NFR5.5, NFR14.1). */
describe('U19 web change and admin schema', () => {
  let t: TestDb;
  let s: Seeded;
  const logoId = randomUUID();

  beforeAll(async () => {
    t = await freshDatabase();
    s = await seedOrganisations(t);
    await t.pool('ce_migrate').query(
      `INSERT INTO organisation_logos (logo_id, organisation_id, object_key, content_type, size_bytes)
       VALUES ($1, $2, $3, 'image/png', 120)`,
      [logoId, s.acme.organisationId, `${s.acme.organisationId}/logo/${logoId}`],
    );
  });
  afterAll(() => t.close());

  it('organisation_logos has row-level security on', async () => {
    const { rows } = await t
      .pool('superuser')
      .query(
        `SELECT rowsecurity FROM pg_tables WHERE schemaname = 'public' AND tablename = 'organisation_logos'`,
      );
    expect(rows).toEqual([{ rowsecurity: true }]);
  });

  it("hides one organisation's logos from another and refuses writing into it", async () => {
    const a = s.acme.organisationId;
    const b = s.globex.organisationId;
    expect((await asRole(t, 'ce_api', a, 'SELECT logo_id FROM organisation_logos')).rows).toEqual([
      { logo_id: logoId },
    ]);
    expect((await asRole(t, 'ce_api', b, 'SELECT 1 FROM organisation_logos')).rows).toEqual([]);
    expect((await asRole(t, 'ce_api', b, 'DELETE FROM organisation_logos')).rowCount).toBe(0);
    await expect(
      asRole(
        t,
        'ce_api',
        b,
        `INSERT INTO organisation_logos (organisation_id, object_key, content_type, size_bytes)
         VALUES ($1, 'k', 'image/png', 1)`,
        [a],
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('lets ce_api insert and delete its own logos and gives ce_worker nothing', async () => {
    const a = s.acme.organisationId;
    const inserted = await asRole(
      t,
      'ce_api',
      a,
      `INSERT INTO organisation_logos (organisation_id, object_key, content_type, size_bytes)
       VALUES ($1, 'k', 'image/svg+xml', 10) RETURNING logo_id`,
      [a],
    );
    expect(inserted.rowCount).toBe(1);
    expect((await asRole(t, 'ce_api', a, 'DELETE FROM organisation_logos')).rowCount).toBe(1);
    await expect(
      asRole(t, 'ce_worker', a, 'SELECT 1 FROM organisation_logos'),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('refuses a logo of an unknown type or over 512 KB', async () => {
    const insert = (type: string, size: number) =>
      t
        .pool('ce_migrate')
        .query(
          `INSERT INTO organisation_logos (organisation_id, object_key, content_type, size_bytes) VALUES ($1, 'k', $2, $3)`,
          [s.acme.organisationId, type, size],
        );
    await expect(insert('image/gif', 10)).rejects.toMatchObject({ code: '23514' });
    await expect(insert('image/png', 524_289)).rejects.toMatchObject({ code: '23514' });
  });

  it('adds the setup-guide columns, which ce_api may update, with the step between 1 and 4', async () => {
    const a = s.acme.organisationId;
    const updated = await asRole(
      t,
      'ce_api',
      a,
      `UPDATE organisations SET setup_guide_step = 3, setup_guide_completed_at = now()
        WHERE organisation_id = $1`,
      [a],
    );
    expect(updated.rowCount).toBe(1);
    await expect(
      asRole(
        t,
        'ce_api',
        a,
        'UPDATE organisations SET setup_guide_step = 5 WHERE organisation_id = $1',
        [a],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it.each([
    ['user_directory_name_idx', 'user', /\(organisation_id, lower\(name\) text_pattern_ops\)/],
    ['groups_directory_name_idx', 'groups', /\(organisation_id, lower\(name\) text_pattern_ops\)/],
    [
      'invitations_pending_page_idx',
      'invitations',
      /\(organisation_id, created_at DESC, invitation_id\) WHERE \(status = 'pending'::text\)/,
    ],
  ])('creates the index %s on %s', async (name, table, shape) => {
    const { rows } = await t
      .pool('superuser')
      .query(`SELECT tablename, indexdef FROM pg_indexes WHERE indexname = $1`, [name]);
    expect(rows[0]?.tablename).toBe(table);
    expect(rows[0]?.indexdef).toMatch(shape);
  });
});

/** NFR10.6, AC6.7.3: organisations that already have an Admin never see the setup guide. */
describe('U19 migration on an existing database', () => {
  let t: TestDb;
  const env = seedEnv();
  const su = (text: string, params: unknown[] = []) => t.pool('superuser').query(text, params);

  async function migrate(target?: string) {
    const pool = new pg.Pool({ connectionString: t.url('ce_migrate'), max: 1 });
    const db = new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
    try {
      const migrator = new Migrator({ db, provider: { getMigrations: async () => MIGRATIONS } });
      const { error } = target
        ? await migrator.migrateTo(target)
        : await migrator.migrateToLatest();
      if (error) throw error;
      if (target) {
        await setupJobQueue(t.url('ce_migrate'));
        await applyGrants(db);
        await runSeed(db, createAuth({ pool, secret: env.BETTER_AUTH_SECRET! }), env);
      }
    } finally {
      await db.destroy();
    }
  }

  beforeAll(async () => {
    t = await freshDatabase({ migrated: false });
    await migrate('0024_knowledge_query');
    // An organisation still waiting for its first Admin (self-hosted first run not claimed).
    await su(`INSERT INTO organisations (name, address) VALUES ('Empty Ltd', 'empty-ltd')`);
    await migrate();
  });
  afterAll(() => t.close());

  it('marks the setup guide finished for organisations with an Admin, and only those', async () => {
    const { rows } = await su(
      `SELECT address, setup_guide_completed_at IS NOT NULL AS done, setup_guide_step
         FROM organisations ORDER BY address`,
    );
    expect(rows).toEqual([
      { address: 'acme', done: true, setup_guide_step: null },
      { address: 'empty-ltd', done: false, setup_guide_step: null },
      { address: 'globex', done: true, setup_guide_step: null },
    ]);
  });
});
