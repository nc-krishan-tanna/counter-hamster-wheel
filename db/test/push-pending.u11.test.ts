import { createHash, randomUUID } from 'node:crypto';
import { Kysely, PostgresDialect } from 'kysely';
import { Migrator } from 'kysely/migration';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshDatabase, type TestDb } from '../../test/postgres.ts';
import { seedOrganisations, type Seeded } from '../../test/fixtures.ts';
import { MIGRATIONS } from '../src/migrate.ts';
import type { Database } from '../src/schema.ts';

const hashOf = () => createHash('sha256').update(randomUUID()).digest('hex');

/**
 * U11 NFR5.24 (security design, The U8 push changes): migration 0019 adds a pending push token
 * with a 10-minute life, makes the active token nullable, and replaces ingestion_push_target so
 * it also says whether the match was the pending token.
 */
describe('migration 0019: pending push tokens', () => {
  let t: TestDb;
  let s: Seeded;

  beforeAll(async () => {
    t = await freshDatabase();
    s = await seedOrganisations(t);
    await su(
      `INSERT INTO connector_kinds (kind_id, display_name, contract_version, status, scope_kinds, credential_fields, push_mode)
       VALUES ('test-kind', 'Test kind', 1, 'available', '{folder}', '[]', 'webhook')
       ON CONFLICT DO NOTHING`,
    );
  });
  afterAll(() => t.close());

  const su = (text: string, params: unknown[] = []) => t.pool('superuser').query(text, params);
  async function asApi(organisationId: string | null, text: string, params: unknown[] = []) {
    const client = await t.pool('ce_api').connect();
    try {
      await client.query('BEGIN');
      if (organisationId)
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

  it('adds pending_token_hash (unique) and pending_since, both nullable, and makes token_hash nullable', async () => {
    const { rows } = await su(
      `SELECT column_name, data_type, is_nullable FROM information_schema.columns
        WHERE table_name = 'push_subscriptions' AND column_name IN ('token_hash', 'pending_token_hash', 'pending_since')
        ORDER BY column_name`,
    );
    expect(rows).toEqual([
      { column_name: 'pending_since', data_type: 'timestamp with time zone', is_nullable: 'YES' },
      { column_name: 'pending_token_hash', data_type: 'text', is_nullable: 'YES' },
      { column_name: 'token_hash', data_type: 'text', is_nullable: 'YES' },
    ]);
    const org = s.acme.organisationId;
    const [a, b] = [await connection(org), await connection(org)];
    const pending = hashOf();
    await su(
      `INSERT INTO push_subscriptions (connection_id, organisation_id, pending_token_hash, pending_since) VALUES ($1, $2, $3, now())`,
      [a, org, pending],
    );
    await expect(
      su(
        `INSERT INTO push_subscriptions (connection_id, organisation_id, pending_token_hash, pending_since) VALUES ($1, $2, $3, now())`,
        [b, org, pending],
      ),
    ).rejects.toMatchObject({ code: '23505' });
    const active = hashOf();
    await su(
      `INSERT INTO push_subscriptions (connection_id, organisation_id, token_hash) VALUES ($1, $2, $3)`,
      [b, org, active],
    );
    const c = await connection(org);
    await expect(
      su(
        `INSERT INTO push_subscriptions (connection_id, organisation_id, token_hash) VALUES ($1, $2, $3)`,
        [c, org, active],
      ),
    ).rejects.toMatchObject({ code: '23505' });
  });

  it('ingestion_push_target says pending false for the active token, true for a pending one within 10 minutes, and nothing for an older one', async () => {
    const org = s.globex.organisationId;
    const [a, b, c] = [await connection(org), await connection(org), await connection(org)];
    const [active, fresh, old, alsoActive] = [hashOf(), hashOf(), hashOf(), hashOf()];
    await su(
      `INSERT INTO push_subscriptions (connection_id, organisation_id, token_hash) VALUES ($1, $2, $3)`,
      [a, org, active],
    );
    await su(
      `INSERT INTO push_subscriptions (connection_id, organisation_id, token_hash, pending_token_hash, pending_since)
       VALUES ($1, $2, $3, $4, now() - interval '9 minutes')`,
      [b, org, alsoActive, fresh],
    );
    await su(
      `INSERT INTO push_subscriptions (connection_id, organisation_id, pending_token_hash, pending_since)
       VALUES ($1, $2, $3, now() - interval '11 minutes')`,
      [c, org, old],
    );
    const target = async (hash: string) =>
      (await asApi(null, `SELECT * FROM ingestion_push_target($1)`, [hash])).rows;
    expect(await target(active)).toEqual([
      { organisation_id: org, connection_id: a, kind_id: 'test-kind', pending: false },
    ]);
    expect(await target(fresh)).toEqual([
      { organisation_id: org, connection_id: b, kind_id: 'test-kind', pending: true },
    ]);
    expect(await target(alsoActive)).toEqual([
      { organisation_id: org, connection_id: b, kind_id: 'test-kind', pending: false },
    ]);
    expect(await target(old)).toEqual([]);
  });

  it('is SECURITY DEFINER, callable by ce_api and not by PUBLIC; row-level security still isolates push_subscriptions', async () => {
    const { rows } = await su(
      `SELECT p.prosecdef, p.proconfig,
              has_function_privilege('ce_api', p.oid, 'EXECUTE') AS api,
              has_function_privilege('ce_worker', p.oid, 'EXECUTE') AS worker
         FROM pg_proc p WHERE p.proname = 'ingestion_push_target'`,
    );
    expect(rows).toEqual([
      {
        prosecdef: true,
        proconfig: ['search_path=pg_catalog, public'],
        api: true,
        worker: false,
      },
    ]);
    const acme = s.acme.organisationId;
    const c = await connection(acme);
    await su(
      `INSERT INTO push_subscriptions (connection_id, organisation_id, pending_token_hash, pending_since) VALUES ($1, $2, $3, now())`,
      [c, acme, hashOf()],
    );
    expect(
      (
        await asApi(
          s.globex.organisationId,
          `SELECT 1 FROM push_subscriptions WHERE connection_id = $1`,
          [c],
        )
      ).rows,
    ).toEqual([]);
    expect(
      (await asApi(acme, `SELECT 1 FROM push_subscriptions WHERE connection_id = $1`, [c])).rows,
    ).toHaveLength(1);
  });

  it('rows written before 0019 keep working after it', async () => {
    const old = await freshDatabase({ migrated: false });
    const pool = new pg.Pool({ connectionString: old.url('ce_migrate'), max: 1 });
    const db = new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
    const q = (text: string, p: unknown[] = []) => old.pool('superuser').query(text, p);
    try {
      const migrator = new Migrator({ db, provider: { getMigrations: async () => MIGRATIONS } });
      expect((await migrator.migrateTo('0018_ingestion')).error).toBeUndefined();
      const org = (
        await q(
          `INSERT INTO organisations (name, address) VALUES ('Generated', 'generated-u11') RETURNING organisation_id`,
        )
      ).rows[0].organisation_id as string;
      await q(
        `INSERT INTO connector_kinds (kind_id, display_name, contract_version, status, push_mode)
         VALUES ('test-kind', 'Test kind', 1, 'available', 'webhook') ON CONFLICT DO NOTHING`,
      );
      const c = (
        await q(
          `INSERT INTO connections (organisation_id, kind_id, display_name) VALUES ($1, 'test-kind', 'Test') RETURNING connection_id`,
          [org],
        )
      ).rows[0].connection_id as string;
      const hash = hashOf();
      await q(
        `INSERT INTO push_subscriptions (connection_id, organisation_id, token_hash, provider_subscription_id, expires_at)
         VALUES ($1, $2, $3, 'sub-1', now() + interval '1 day')`,
        [c, org, hash],
      );
      expect((await migrator.migrateToLatest()).error).toBeUndefined();
      const after = await q(
        `SELECT token_hash, provider_subscription_id, pending_token_hash, pending_since FROM push_subscriptions WHERE connection_id = $1`,
        [c],
      );
      expect(after.rows).toEqual([
        {
          token_hash: hash,
          provider_subscription_id: 'sub-1',
          pending_token_hash: null,
          pending_since: null,
        },
      ]);
      expect((await q(`SELECT * FROM ingestion_push_target($1)`, [hash])).rows).toEqual([
        { organisation_id: org, connection_id: c, kind_id: 'test-kind', pending: false },
      ]);
    } finally {
      await db.destroy();
      await old.close();
    }
  });
});
