import { randomUUID } from 'node:crypto';
import { Kysely, PostgresDialect } from 'kysely';
import { Migrator } from 'kysely/migration';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshDatabase, type TestDb } from '../../test/postgres.ts';
import { insertApprovedItem, seedEnv, type SeededOrg } from '../../test/fixtures.ts';
import { createAuth } from '../src/auth.ts';
import { applyGrants } from '../src/grants.ts';
import { MIGRATIONS, runMigrate } from '../src/migrate.ts';
import { JOB_TYPES, setupJobQueue } from '../src/queues.ts';
import type { Database } from '../src/schema.ts';
import { runSeed } from '../src/seed.ts';

const U9_JOBS = ['content.backfill', 'extraction.backlog-check'];

/** A database as U19 left it: migrations to 0025, U19's queues, grants and the seed. */
async function u19Database(t: TestDb, env: Record<string, string>) {
  const pool = new pg.Pool({ connectionString: t.url('ce_migrate'), max: 1 });
  const db = new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
  try {
    const migrator = new Migrator({ db, provider: { getMigrations: async () => MIGRATIONS } });
    const { error } = await migrator.migrateTo('0025_web_change_admin');
    if (error) throw error;
    await setupJobQueue(
      t.url('ce_migrate'),
      JOB_TYPES.filter((type) => !U9_JOBS.includes(type)),
    );
    await applyGrants(db);
    await runSeed(db, createAuth({ pool, secret: env.BETTER_AUTH_SECRET! }), env);
  } finally {
    await db.destroy();
  }
}

/**
 * U9 plan Step 6 (cicd-pipeline.md, Upgrade test): from `0025_web_change_admin` with proposals,
 * items and source versions present, migrate to `0026_extraction`. Existing rows keep their
 * values, the new proposal columns take their defaults, and the previous release's queries run.
 */
describe('migrating a U19 database to U9', () => {
  let t: TestDb;
  const env = seedEnv();
  const q = (text: string, p: unknown[] = []) => t.pool('superuser').query(text, p);
  let item: { itemId: string; proposalId: string };
  let doc: string;
  let before: { proposals: unknown[]; versions: unknown[] };

  beforeAll(async () => {
    t = await freshDatabase({ migrated: false });
    await u19Database(t, env);
    const org = (await q(`SELECT organisation_id FROM organisations WHERE address = 'acme'`))
      .rows[0]!.organisation_id as string;
    const owner = (await q(`SELECT id FROM "user" WHERE email = 'owner@acme.example'`)).rows[0]!
      .id as string;
    const group = (await q(`SELECT group_id FROM groups WHERE organisation_id = $1 LIMIT 1`, [org]))
      .rows[0]!.group_id as string;
    item = await insertApprovedItem(t, {
      organisationId: org,
      ownerId: owner,
      groupId: group,
    } as SeededOrg);
    doc = (
      await q(
        `INSERT INTO source_documents (organisation_id, connection_id, external_id, kind, title, source_timestamp, status)
         SELECT organisation_id, connection_id, 'ext-1', 'document', 'Generated', now(), 'active'
           FROM connections WHERE organisation_id = $1 AND kind_id = 'upload'
         RETURNING source_document_id`,
        [org],
      )
    ).rows[0]!.source_document_id as string;
    await q(
      `INSERT INTO source_document_versions (source_document_id, organisation_id, version_number, content_hash, text_ref, excerpt_index, text_length, changed_at)
       VALUES ($1, $2, 1, $3, $4, '[{"start":0,"end":5,"hash":"h1"}]', 5, now())`,
      [doc, org, 'c'.repeat(64), `${org}/docs/${doc}/1/text`],
    );
    before = {
      proposals: (await q(`SELECT * FROM proposals ORDER BY proposal_id`)).rows,
      versions: (await q(`SELECT * FROM source_document_versions`)).rows,
    };
    await runMigrate({ url: t.url('ce_migrate'), env });
    await runMigrate({ url: t.url('ce_migrate'), env }); // idempotent
  });
  afterAll(() => t.close());

  it('keeps every proposal and source version, adding unsure false and re_raised_from null', async () => {
    const after = (await q(`SELECT * FROM proposals ORDER BY proposal_id`)).rows;
    const withoutU9 = (row: Record<string, unknown>) => {
      const rest = { ...row };
      delete rest.unsure;
      delete rest.re_raised_from;
      return rest;
    };
    expect(after.map(withoutU9)).toEqual(before.proposals);
    expect(after.map((r) => [r.unsure, r.re_raised_from])).toEqual(
      before.proposals.map(() => [false, null]),
    );
    expect((await q(`SELECT * FROM source_document_versions`)).rows).toEqual(before.versions);
  });

  it('creates the eight tables, empty, and the two new queues', async () => {
    for (const table of [
      'extraction_documents',
      'extraction_runs',
      'read_passages',
      'extraction_statements',
      'sightings',
      'item_strength',
      'extraction_usage',
      'extraction_settings',
    ])
      expect((await q(`SELECT count(*)::int AS n FROM ${table}`)).rows).toEqual([{ n: 0 }]);
    const { rows } = await q(`SELECT name FROM pgboss.queue WHERE name = ANY($1) ORDER BY name`, [
      [...U9_JOBS, ...U9_JOBS.map((j) => `${j}.dead`)],
    ]);
    expect(rows.map((r) => r.name)).toEqual([
      'content.backfill',
      'content.backfill.dead',
      'extraction.backlog-check',
      'extraction.backlog-check.dead',
    ]);
    const expiry = await q(
      `SELECT name, expire_seconds FROM pgboss.queue WHERE name IN ('content.changed', 'content.backfill') ORDER BY name`,
    );
    expect(expiry.rows).toEqual([
      { name: 'content.backfill', expire_seconds: 900 },
      { name: 'content.changed', expire_seconds: 900 },
    ]);
  });

  it("runs the previous release's proposal insert and item read as ce_api", async () => {
    const client = await t.pool('ce_api').connect();
    try {
      const org = (await q(`SELECT organisation_id FROM organisations WHERE address = 'acme'`))
        .rows[0]!.organisation_id as string;
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.organisation_id', $1, true)", [org]);
      const owner = (await q(`SELECT id FROM "user" WHERE email = 'owner@acme.example'`)).rows[0]!
        .id as string;
      // U19's insert names only the columns it knows.
      const inserted = await client.query(
        `INSERT INTO proposals (proposal_id, organisation_id, kind, item_id, base_version_id, changes, reason, origin, proposer_kind, proposer_id, status, idempotency_key, request_hash)
         VALUES ($1, $2, 'create', $3, NULL, '{"title":"x"}', 'r', 'person', 'user', $4, 'open', $5, 'h')
         RETURNING unsure, re_raised_from`,
        [randomUUID(), org, randomUUID(), owner, randomUUID()],
      );
      expect(inserted.rows).toEqual([{ unsure: false, re_raised_from: null }]);
      const read = await client.query(
        `SELECT i.item_id, v.title, v.sources FROM items i JOIN item_versions v ON v.version_id = i.current_version_id WHERE i.item_id = $1`,
        [item.itemId],
      );
      expect(read.rows).toHaveLength(1);
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
  });
});
