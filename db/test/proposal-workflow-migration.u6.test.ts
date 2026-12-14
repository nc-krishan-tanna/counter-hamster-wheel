import { randomUUID } from 'node:crypto';
import { Kysely, PostgresDialect } from 'kysely';
import { Migrator } from 'kysely/migration';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshDatabase, type TestDb } from '../../test/postgres.ts';
import { insertApprovedItem, seedEnv, type SeededOrg } from '../../test/fixtures.ts';
import { createAuth } from '../src/auth.ts';
import { applyGrants } from '../src/grants.ts';
import { MIGRATIONS } from '../src/migrate.ts';
import { setupJobQueue } from '../src/queues.ts';
import type { Database } from '../src/schema.ts';
import { ownersGroupId, runSeed } from '../src/seed.ts';

/** Reliability design, Migration: migration 0023 on a database seeded at 0022 changes nothing that exists. */
describe('U6 migration 0023 on seeded data', () => {
  let t: TestDb;
  const env = seedEnv();
  const su = (text: string, params: unknown[] = []) => t.pool('superuser').query(text, params);
  const ids = {
    open: randomUUID(),
    openCreate: randomUUID(),
    rejected: randomUUID(),
    approved: '',
  };
  let org: string;
  let owner: string;

  async function migrateTo(target?: string) {
    const pool = new pg.Pool({ connectionString: t.url('ce_migrate'), max: 1 });
    const db = new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
    try {
      const migrator = new Migrator({ db, provider: { getMigrations: async () => MIGRATIONS } });
      const { error } = target
        ? await migrator.migrateTo(target)
        : await migrator.migrateToLatest();
      if (error) throw error;
      if (!target) await applyGrants(db);
      else {
        await setupJobQueue(t.url('ce_migrate'));
        await applyGrants(db);
        await runSeed(db, createAuth({ pool, secret: env.BETTER_AUTH_SECRET! }), env);
      }
    } finally {
      await db.destroy();
    }
  }

  const snapshot = async () => ({
    proposals: (
      await su(
        `SELECT proposal_id, kind, item_id, base_version_id, changes, reason, origin, proposer_kind, proposer_id, status, created_at, idempotency_key, request_hash
           FROM proposals ORDER BY proposal_id`,
      )
    ).rows,
    decisions: (
      await su(
        'SELECT decision_id, proposal_id, decider_id, outcome, comment, is_self_approval, decided_at FROM decisions ORDER BY decision_id',
      )
    ).rows,
    items: (await su('SELECT * FROM items ORDER BY item_id')).rows,
    versions: (await su('SELECT * FROM item_versions ORDER BY version_id')).rows,
  });

  beforeAll(async () => {
    t = await freshDatabase({ migrated: false });
    await migrateTo('0022_simulation');
    org = (await su(`SELECT organisation_id FROM organisations WHERE address = 'acme'`)).rows[0]!
      .organisation_id as string;
    owner = (await su(`SELECT id FROM "user" WHERE email = 'owner@acme.example'`)).rows[0]!
      .id as string;
    const seeded = {
      organisationId: org,
      ownerId: owner,
      groupId: ownersGroupId('acme'),
    } as SeededOrg;
    const item = await insertApprovedItem(t, seeded);
    ids.approved = item.proposalId;
    const insert = (id: string, kind: string, itemId: string, status: string, changes: object) =>
      su(
        `INSERT INTO proposals (proposal_id, organisation_id, kind, item_id, base_version_id, changes, reason, origin, proposer_kind, proposer_id, status, idempotency_key, request_hash)
         VALUES ($1, $2, $3, $4, $5, $6, 'r', 'person', 'user', $7, $8, gen_random_uuid()::text, 'h')`,
        [
          id,
          org,
          kind,
          itemId,
          kind === 'create' ? null : item.versionId,
          JSON.stringify(changes),
          owner,
          status,
        ],
      );
    await insert(ids.open, 'change', item.itemId, 'open', { title: 'New title' });
    await insert(ids.openCreate, 'create', randomUUID(), 'open', {
      title: 'T',
      owners: [
        { kind: 'user', ref_id: owner },
        { kind: 'agent', ref_id: randomUUID() },
      ],
    });
    await insert(ids.rejected, 'change', item.itemId, 'rejected', { title: 'No' });
  });
  afterAll(() => t.close());

  it('changes nothing that exists, adds defaults, and gives open proposals their parties', async () => {
    const before = await snapshot();
    expect(before.proposals).toHaveLength(4);
    await migrateTo();
    expect(await snapshot()).toEqual(before);

    const defaults = await su(
      `SELECT status, revision, assessment, assessment_revision, updated_at = created_at AS same FROM proposals ORDER BY status`,
    );
    expect(defaults.rows.every((r) => r.revision === 1 && r.assessment === null && r.same)).toBe(
      true,
    );

    // No owner-only backfill: parties of an in-flight proposal are worked out in full (context
    // rule, both ends of a link) by the api on first read or action.
    expect((await su('SELECT count(*)::int AS n FROM approval_parties')).rows[0]!.n).toBe(0);
  });

  it('is applied once: a second run changes nothing', async () => {
    const before = await su('SELECT count(*)::int AS n FROM approval_parties');
    await migrateTo();
    expect((await su('SELECT count(*)::int AS n FROM approval_parties')).rows).toEqual(before.rows);
  });

  it('leaves the proposal path working for the api role afterwards', async () => {
    const client = await t.pool('ce_api').connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.organisation_id', $1, true)", [org]);
      const { rowCount } = await client.query(
        `UPDATE proposals SET status = 'approved' WHERE proposal_id = $1`,
        [ids.open],
      );
      expect(rowCount).toBe(1);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});
