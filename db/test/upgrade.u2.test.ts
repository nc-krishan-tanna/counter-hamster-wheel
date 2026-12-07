import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Kysely, PostgresDialect } from 'kysely';
import { Migrator } from 'kysely/migration';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshDatabase, UPGRADE_U2_SQL, type TestDb } from '../../test/postgres.ts';
import { seedEnv } from '../../test/fixtures.ts';
import { createApiAuth } from '../../api/src/auth.ts';
import { createDb } from '../../api/src/db/pool.ts';
import { createAuth, seedSignUp } from '../src/auth.ts';
import { applyGrants } from '../src/grants.ts';
import { checkMigrate, MIGRATIONS, runMigrate } from '../src/migrate.ts';
import { setupJobQueue } from '../src/queues.ts';
import type { Database } from '../src/schema.ts';
import { ownersGroupId, seedEmail } from '../src/seed.ts';

/**
 * A database as U1 left it: U1's four migrations, U1's job queue and grants, and U1's seed
 * (people created through Better Auth as unverified Contributors, the Owners group).
 */
async function u1Database(t: TestDb, env: Record<string, string>) {
  const pool = new pg.Pool({ connectionString: t.url('ce_migrate'), max: 1 });
  const db = new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
  try {
    const migrator = new Migrator({ db, provider: { getMigrations: async () => MIGRATIONS } });
    const { error } = await migrator.migrateTo('0004_row_level_security');
    if (error) throw error;
    await setupJobQueue(t.url('ce_migrate'), []);
    await applyGrants(db);
    const auth = createAuth({ pool, secret: env.BETTER_AUTH_SECRET! });
    for (const [address, key, people] of [
      ['acme', 'ACME', ['owner', 'contributor']],
      ['globex', 'GLOBEX', ['owner']],
    ] as const) {
      const { organisation_id } = await db
        .insertInto('organisations')
        .values({ name: address, address })
        .returning('organisation_id')
        .executeTakeFirstOrThrow();
      for (const who of people) {
        const user = await seedSignUp.run(
          { organisationId: organisation_id, role: 'Contributor' },
          () =>
            auth.api.signUpEmail({
              body: {
                email: seedEmail(who, address),
                password: env[`SEED_${key}_${who.toUpperCase()}_PASSWORD`]!,
                name: `${address} ${who}`,
              },
            }),
        );
        if (who === 'owner') {
          await db
            .insertInto('groups')
            .values({ group_id: ownersGroupId(address), organisation_id, name: 'Owners' })
            .execute();
          await db
            .insertInto('group_members')
            .values({ organisation_id, group_id: ownersGroupId(address), user_id: user.user.id })
            .execute();
        }
      }
    }
  } finally {
    await db.destroy();
  }
}

describe('upgrading a U1 database to U2', () => {
  let t: TestDb;
  const env = seedEnv();
  const people = async () =>
    (
      await t.pool('superuser').query(
        `SELECT u.id, u.name, u.email, u.organisation_id, u.status, u.role, u."emailVerified" AS verified,
                  (SELECT count(*)::int FROM account a WHERE a."userId" = u.id) AS accounts
             FROM "user" u ORDER BY u.email`,
      )
    ).rows;
  const others = async () =>
    (
      await t.pool('superuser').query(
        `SELECT (SELECT string_agg(address, ',' ORDER BY address) FROM organisations) AS orgs,
                  (SELECT string_agg(group_id::text || name, ',' ORDER BY group_id) FROM groups) AS groups,
                  (SELECT count(*)::int FROM group_members) AS members`,
      )
    ).rows[0];

  beforeAll(async () => {
    t = await freshDatabase({ migrated: false });
    await u1Database(t, env);
  });
  afterAll(() => t.close());

  it('lets every pre-existing account sign in and makes each seeded owner Admin, changing nothing else', async () => {
    const before = await people();
    const othersBefore = await others();
    expect(before.every((p) => p.verified === false && p.role === 'Contributor')).toBe(true);
    await runMigrate({ url: t.url('ce_migrate'), env });
    await runMigrate({ url: t.url('ce_migrate'), env }); // idempotent

    const after = await people();
    // Apart from role and verification, every account is exactly as U1 left it.
    const unchangedPart = (p: Record<string, unknown>) => [
      p.id,
      p.name,
      p.email,
      p.organisation_id,
      p.status,
      p.accounts,
    ];
    expect(after.map(unchangedPart)).toEqual(before.map(unchangedPart));
    expect(after.every((p) => p.verified === true)).toBe(true);
    expect(after.map((p) => [p.email, p.role])).toEqual([
      ['contributor@acme.example', 'Contributor'],
      ['owner@acme.example', 'Admin'],
      ['owner@globex.example', 'Admin'],
    ]);
    expect(await others()).toEqual(othersBefore);

    const pool = new pg.Pool({ connectionString: t.url('ce_api'), max: 2 });
    const db = createDb(t.url('ce_api'));
    try {
      const auth = createApiAuth({
        pool,
        db,
        secret: env.BETTER_AUTH_SECRET!,
        baseDomain: 'localhost',
        publicPort: 443,
      });
      const accounts: [string, string][] = [
        [seedEmail('owner', 'acme'), env.SEED_ACME_OWNER_PASSWORD!],
        [seedEmail('contributor', 'acme'), env.SEED_ACME_CONTRIBUTOR_PASSWORD!],
        [seedEmail('owner', 'globex'), env.SEED_GLOBEX_OWNER_PASSWORD!],
      ];
      for (const [email, password] of accounts) {
        const res = await auth.api.signInEmail({ body: { email, password }, asResponse: true });
        expect(res.status, email).toBe(200);
      }
    } finally {
      await pool.end();
      await db.destroy();
    }
  });

  it('touches only the seeded accounts whose seed variables are set', async () => {
    await t
      .pool('superuser')
      .query(
        `UPDATE "user" SET "emailVerified" = false, role = 'Contributor' WHERE email = 'owner@globex.example'`,
      );
    const onlyAcme = { ...env };
    delete onlyAcme.SEED_GLOBEX_OWNER_PASSWORD;
    delete onlyAcme.SEED_GLOBEX_AGENT_TOKEN;
    await runMigrate({ url: t.url('ce_migrate'), env: onlyAcme });
    const globex = (await people()).find((p) => p.email === 'owner@globex.example');
    expect(globex).toMatchObject({ verified: false, role: 'Contributor' });
  });
});

/**
 * `deploy/upgrade-u2.sql` as psql would run it: meta-commands dropped and the psql variable bound
 * as a literal (the test cannot start psql inside the shared container).
 */
function upgradeSql(password: string) {
  return readFileSync(UPGRADE_U2_SQL, 'utf8')
    .split('\n')
    .filter((line) => !line.startsWith('\\'))
    .join('\n')
    .replaceAll(":'system_password'", `'${password.replaceAll("'", "''")}'`);
}

/** Every key a hosted copy needs, with throwaway values. */
const fullEnv = (): Record<string, string> => ({
  DATABASE_URL_MIGRATE: 'x',
  BETTER_AUTH_SECRET: 'x',
  DATABASE_URL_API: 'x',
  DATABASE_URL_WORKER: 'x',
  DATABASE_URL_SYSTEM: 'x',
  PUBLIC_BASE_DOMAIN: 'x',
  SYSTEM_TOKEN_WORKER: 'x',
  MAIL_PROVIDER: 'resend',
  MAIL_PROVIDER_API_KEY: 'x',
  MAIL_FROM_ADDRESS: 'x',
  INSTALL_MODE: 'hosted',
  HOSTING_REGION: 'x',
  OPERATOR_BASE_ADDRESS: 'x',
  BETTER_AUTH_OPERATOR_SECRET: 'x',
  // U4: required by migrate --check; a fresh random value per run.
  AI_KEY_ENCRYPTION_KEYS: `1:${randomBytes(32).toString('base64')}`,
  // U8: the hosted object store (Supabase Storage's S3 API).
  OBJECT_STORE_ENDPOINT: 'x',
  OBJECT_STORE_PUBLIC_URL: 'x',
  OBJECT_STORE_ACCESS_KEY: 'x',
  OBJECT_STORE_SECRET_KEY: 'x',
});

describe('U2 upgrade path', () => {
  let t: TestDb;
  beforeAll(async () => {
    t = await freshDatabase({ migrated: false });
  });
  afterAll(() => t.close());

  const roleSnapshot = async () =>
    (
      await t
        .pool('superuser')
        .query(
          "SELECT rolname, rolsuper, rolcreaterole, rolcreatedb, rolbypassrls, rolcanlogin FROM pg_roles WHERE rolname LIKE 'ce\\_%' ORDER BY 1",
        )
    ).rows;

  it('runs twice on a U1-only database and leaves the same result', async () => {
    const before = await roleSnapshot();
    await t.pool('superuser').query(upgradeSql('another-password-ignored'));
    const once = await roleSnapshot();
    await t.pool('superuser').query(upgradeSql('another-password-ignored'));
    expect(await roleSnapshot()).toEqual(once);
    expect(once).toEqual(before);
    expect(once.map((r) => r.rolname)).toContain('ce_system');
    // The existing password still works: an existing role is left alone.
    await expect(t.pool('ce_system').query('SELECT 1')).resolves.toBeTruthy();
  });

  it('refuses to run without the system_password variable', async () => {
    await expect(t.pool('superuser').query(upgradeSql(''))).rejects.toThrow(/system_password/);
  });

  it('migrate --check passes with every key and the role present, and changes nothing', async () => {
    expect(await checkMigrate({ url: t.url('ce_migrate'), env: fullEnv() })).toEqual([]);
    const { rows } = await t
      .pool('superuser')
      .query("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'public'");
    expect(rows).toEqual([{ n: 0 }]);
  });

  it('migrate --check names each missing key, never a value', async () => {
    const env = fullEnv();
    delete env.DATABASE_URL_SYSTEM;
    delete env.OPERATOR_BASE_ADDRESS;
    env.MAIL_PROVIDER_API_KEY = '';
    const missing = await checkMigrate({ url: t.url('ce_migrate'), env });
    expect(missing).toEqual([
      'DATABASE_URL_SYSTEM',
      'MAIL_PROVIDER_API_KEY',
      'OPERATOR_BASE_ADDRESS',
    ]);
  });

  it('migrate --check needs fewer keys on a self-hosted install', async () => {
    const env = fullEnv();
    env.INSTALL_MODE = 'self-hosted';
    delete env.HOSTING_REGION;
    delete env.OPERATOR_BASE_ADDRESS;
    delete env.BETTER_AUTH_OPERATOR_SECRET;
    expect(await checkMigrate({ url: t.url('ce_migrate'), env })).toEqual([]);
  });

  it('U8: migrate --check names the object store keys a hosted copy is missing', async () => {
    const env = fullEnv();
    delete env.OBJECT_STORE_ENDPOINT;
    delete env.OBJECT_STORE_PUBLIC_URL;
    delete env.OBJECT_STORE_ACCESS_KEY;
    delete env.OBJECT_STORE_SECRET_KEY;
    expect(await checkMigrate({ url: t.url('ce_migrate'), env })).toEqual([
      'OBJECT_STORE_ACCESS_KEY',
      'OBJECT_STORE_ENDPOINT',
      'OBJECT_STORE_PUBLIC_URL',
      'OBJECT_STORE_SECRET_KEY',
    ]);
    // Self-hosted reads the key pair from garage-init's file, so none of them is needed there.
    env.INSTALL_MODE = 'self-hosted';
    expect(await checkMigrate({ url: t.url('ce_migrate'), env })).toEqual([]);
  });

  it('migrate --check names deploy/upgrade-u2.sql when the ce_system role is missing', async () => {
    const missing = await checkMigrate({
      url: t.url('ce_migrate'),
      env: fullEnv(),
      systemRole: 'ce_system_not_created',
    });
    expect(missing).toEqual(['role ce_system_not_created (run deploy/upgrade-u2.sql)']);
  });
});
