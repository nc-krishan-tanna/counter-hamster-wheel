/**
 * The `migrate` image entry point (one-shot, as ce_migrate): Kysely migrations (tables, row-level
 * security, the definer functions), pg-boss schema and queues, grants, then the seed. Every part is
 * idempotent, so running the same release's migrate twice changes nothing; then it exits 0.
 * `migrate --check` (U2, infrastructure CI/CD) only verifies the deploy is ready and changes nothing.
 */
import { Kysely, PostgresDialect, sql } from 'kysely';
import { Migrator, type Migration } from 'kysely/migration';
import pg from 'pg';
import { KeyringError, openKey, parseKeyring } from './ai-key-seal.ts';
import { createAuth } from './auth.ts';
import { deployMissingKeys, migrateConfig } from './config.ts';
import { applyGrants } from './grants.ts';
import * as m0001 from './migrations/0001_organisations.ts';
import * as m0002 from './migrations/0002_better_auth.ts';
import * as m0003 from './migrations/0003_knowledge.ts';
import * as m0004 from './migrations/0004_row_level_security.ts';
import * as m0005 from './migrations/0005_tenancy.ts';
import * as m0006 from './migrations/0006_identity.ts';
import * as m0007 from './migrations/0007_settings.ts';
import * as m0008 from './migrations/0008_rate_limits_and_operators.ts';
import * as m0009 from './migrations/0009_policies_grants_functions.ts';
import * as m0010 from './migrations/0010_item_types.ts';
import * as m0011 from './migrations/0011_versions_and_links.ts';
import * as m0012 from './migrations/0012_ownership_confirmations_search.ts';
import * as m0013 from './migrations/0013_u3_policies_grants.ts';
import * as m0014 from './migrations/0014_owner_groups_contributor.ts';
import * as m0015 from './migrations/0015_ai_gateway.ts';
import * as m0016 from './migrations/0016_risk_settings.ts';
import * as m0017 from './migrations/0017_notifications_freshness.ts';
import * as m0018 from './migrations/0018_ingestion.ts';
import * as m0019 from './migrations/0019_push_pending.ts';
import * as m0020 from './migrations/0020_push_changes.ts';
import * as m0021 from './migrations/0021_export_imports.ts';
import * as m0022 from './migrations/0022_simulation.ts';
import * as m0023 from './migrations/0023_proposal_workflow.ts';
import * as m0024 from './migrations/0024_knowledge_query.ts';
import * as m0025 from './migrations/0025_web_change_admin.ts';
import * as m0026 from './migrations/0026_extraction.ts';
import * as m0027 from './migrations/0027_chat_assistant.ts';
import { setupJobQueue } from './queues.ts';
import type { Database } from './schema.ts';
import { ensureSelfHostedOrganisation, runSeed } from './seed.ts';

/** Every release's migrations by name, in order (exported for the U1-to-U2 upgrade test). */
export const MIGRATIONS: Record<string, Migration> = {
  '0001_organisations': m0001,
  '0002_better_auth': m0002,
  '0003_knowledge': m0003,
  '0004_row_level_security': m0004,
  '0005_tenancy': m0005,
  '0006_identity': m0006,
  '0007_settings': m0007,
  '0008_rate_limits_and_operators': m0008,
  '0009_policies_grants_functions': m0009,
  '0010_item_types': m0010,
  '0011_versions_and_links': m0011,
  '0012_ownership_confirmations_search': m0012,
  '0013_u3_policies_grants': m0013,
  '0014_owner_groups_contributor': m0014,
  '0015_ai_gateway': m0015,
  '0016_risk_settings': m0016,
  '0017_notifications_freshness': m0017,
  '0018_ingestion': m0018,
  '0019_push_pending': m0019,
  '0020_push_changes': m0020,
  '0021_export_imports': m0021,
  '0022_simulation': m0022,
  '0023_proposal_workflow': m0023,
  '0024_knowledge_query': m0024,
  '0025_web_change_admin': m0025,
  '0026_extraction': m0026,
  '0027_chat_assistant': m0027,
};

const SYSTEM_ROLE = 'ce_system';
const missingRole = (role: string) => `role ${role} (run deploy/upgrade-u2.sql)`;

async function roleExists(url: string, role: string) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const { rowCount } = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role]);
    return rowCount === 1;
  } finally {
    await client.end();
  }
}

/**
 * U4 (security design, start-up check): as the owner role, which reads across organisations,
 * every key version a stored credential uses must be listed in `AI_KEY_ENCRYPTION_KEYS` and open
 * one credential. Problems name the variable and versions only, never a value. `required: false`
 * (a plain migrate run) accepts a missing value while no credential is stored.
 */
export async function checkAiKeys(
  db: Kysely<Database>,
  value: string | undefined,
  options: { required: boolean },
): Promise<string[]> {
  const { rows: exists } = await sql<{ t: string | null }>`
    SELECT to_regclass('public.ai_provider_credentials')::text AS t
  `.execute(db);
  const samples = exists[0]?.t
    ? await db
        .selectFrom('ai_provider_credentials')
        .distinctOn('key_version')
        .select(['id', 'organisation_id', 'key_version', 'nonce', 'ciphertext', 'auth_tag'])
        .orderBy('key_version')
        .orderBy('created_at')
        .execute()
    : [];
  if (!value && !options.required && samples.length === 0) return [];
  let ring;
  try {
    ring = parseKeyring(value);
  } catch (error) {
    return [error instanceof KeyringError ? error.message : 'AI_KEY_ENCRYPTION_KEYS'];
  }
  const problems: string[] = [];
  for (const c of samples) {
    const opened = openKey(
      ring,
      { keyVersion: c.key_version, nonce: c.nonce, ciphertext: c.ciphertext, authTag: c.auth_tag },
      { organisationId: c.organisation_id, credentialId: c.id },
    );
    if (!opened.ok)
      problems.push(
        opened.reason === 'unlisted'
          ? `AI_KEY_ENCRYPTION_KEYS is missing version ${c.key_version}, which stored keys use`
          : `AI_KEY_ENCRYPTION_KEYS version ${c.key_version} cannot open a stored key`,
      );
  }
  return problems;
}

/**
 * The deploy preflight: every required key present (by name), the AI encryption keys able to open
 * the stored provider keys, and the ce_system role created. Returns what is missing; reads only,
 * so the running copy is untouched either way.
 */
export async function checkMigrate(input: {
  url: string;
  env: NodeJS.ProcessEnv;
  systemRole?: string;
}): Promise<string[]> {
  const role = input.systemRole ?? SYSTEM_ROLE;
  const missing = deployMissingKeys(input.env);
  if (!(await roleExists(input.url, role))) {
    missing.push(missingRole(role));
    return missing;
  }
  if (input.env.AI_KEY_ENCRYPTION_KEYS) {
    const db = new Kysely<Database>({
      dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString: input.url, max: 1 }) }),
    });
    try {
      missing.push(
        ...(await checkAiKeys(db, input.env.AI_KEY_ENCRYPTION_KEYS, { required: true })),
      );
    } finally {
      await db.destroy();
    }
  }
  return missing;
}

export async function runMigrate({ url, env }: { url: string; env: NodeJS.ProcessEnv }) {
  // Stop before changing anything when the U2 upgrade script has not been run.
  if (!(await roleExists(url, SYSTEM_ROLE))) throw new Error(`missing ${missingRole(SYSTEM_ROLE)}`);
  const pool = new pg.Pool({ connectionString: url, max: 1 });
  const db = new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
  try {
    const migrator = new Migrator({ db, provider: { getMigrations: async () => MIGRATIONS } });
    const { error } = await migrator.migrateToLatest();
    if (error) throw error;
    // U4: a wrong or missing encryption key stops here, before api starts (security design).
    const problems = await checkAiKeys(db, env.AI_KEY_ENCRYPTION_KEYS, { required: false });
    if (problems.length > 0) throw new Error(problems.join('; '));
    await setupJobQueue(url);
    await applyGrants(db);
    await ensureSelfHostedOrganisation(db, env);
    if (env.BETTER_AUTH_SECRET) {
      await runSeed(db, createAuth({ pool, secret: env.BETTER_AUTH_SECRET }), env);
    }
  } finally {
    await db.destroy();
  }
}

if (import.meta.main) {
  if (process.argv.includes('--check')) {
    const url = process.env.DATABASE_URL_MIGRATE ?? '';
    const missing = url
      ? await checkMigrate({ url, env: process.env }).catch(() => [
          'DATABASE_URL_MIGRATE (unreachable)',
        ])
      : deployMissingKeys(process.env);
    if (missing.length > 0) {
      console.error(`migrate --check: missing ${missing.join(', ')}`);
      process.exit(1);
    }
    console.log('migrate --check: ready');
    process.exit(0);
  }
  const config = migrateConfig();
  runMigrate({ url: config.DATABASE_URL_MIGRATE, env: process.env }).then(
    () => process.exit(0),
    (error: unknown) => {
      // The message only: the connection string (with its password) is never printed.
      console.error('migrate failed:', error instanceof Error ? error.message : 'unknown error');
      process.exit(1);
    },
  );
}
