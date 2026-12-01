import { randomUUID } from 'node:crypto';
import { Kysely, PostgresDialect } from 'kysely';
import { Migrator } from 'kysely/migration';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshDatabase, type TestDb } from '../../test/postgres.ts';
import { seedEnv } from '../../test/fixtures.ts';
import { createAuth } from '../src/auth.ts';
import { applyGrants } from '../src/grants.ts';
import { MIGRATIONS, runMigrate } from '../src/migrate.ts';
import { setupJobQueue } from '../src/queues.ts';
import type { Database } from '../src/schema.ts';
import { ownersGroupId, runSeed } from '../src/seed.ts';
import type { Principal } from '../../api/src/access/principal.ts';
import { createDb } from '../../api/src/db/pool.ts';
import { propose } from '../../api/src/domain/propose.ts';

/** A database as U2 left it: migrations 0001 to 0009, queues, grants and the seed. */
async function u2Database(t: TestDb, env: Record<string, string>) {
  const pool = new pg.Pool({ connectionString: t.url('ce_migrate'), max: 1 });
  const db = new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
  try {
    const migrator = new Migrator({ db, provider: { getMigrations: async () => MIGRATIONS } });
    const { error } = await migrator.migrateTo('0009_policies_grants_functions');
    if (error) throw error;
    await setupJobQueue(t.url('ce_migrate'));
    await applyGrants(db);
    await runSeed(db, createAuth({ pool, secret: env.BETTER_AUTH_SECRET! }), env);
  } finally {
    await db.destroy();
  }
}

/** U1/U2-shaped rows: two items with two versions, a live and a removed link, an applies-to link. */
async function u2Knowledge(t: TestDb) {
  const q = (text: string, p: unknown[] = []) => t.pool('superuser').query(text, p);
  const org = (await q(`SELECT organisation_id FROM organisations WHERE address = 'acme'`)).rows[0]!
    .organisation_id as string;
  const owner = (await q(`SELECT id FROM "user" WHERE email = 'owner@acme.example'`)).rows[0]!
    .id as string;
  await q(
    `UPDATE organisation_settings SET default_review_period_days = 30 WHERE organisation_id = $1`,
    [org],
  );
  // Groups as U2's migration left them: every one a Reader group. The seeded Owners group and a
  // Finance group own the current versions below; an Unused group owns nothing; globex's seeded
  // Owners group owns nothing either (only the seed's upgrade path reaches it).
  const contributor = (await q(`SELECT id FROM "user" WHERE email = 'contributor@acme.example'`))
    .rows[0]!.id as string;
  await q(`UPDATE groups SET role = 'Reader'`);
  const ownersGroup = ownersGroupId('acme');
  const financeGroup = randomUUID();
  const unusedGroup = randomUUID();
  for (const [groupId, name] of [
    [financeGroup, 'Finance'],
    [unusedGroup, 'Unused'],
  ] as const) {
    await q(`INSERT INTO groups (group_id, organisation_id, name) VALUES ($1, $2, $3)`, [
      groupId,
      org,
      name,
    ]);
    await q(`INSERT INTO group_members (organisation_id, group_id, user_id) VALUES ($1, $2, $3)`, [
      org,
      groupId,
      contributor,
    ]);
  }
  const groups = { owners: ownersGroup, finance: financeGroup, unused: unusedGroup };
  const currentOwners = [ownersGroup, financeGroup];
  const ids = { org, owner, groups, items: [] as string[], versions: [] as string[][] };
  const approvedAt = ['2026-11-01T10:00:00Z', '2026-11-02T10:00:00Z'];
  for (const [n, title] of ['Expenses', 'Refunds'].entries()) {
    const item = randomUUID();
    const versions = [randomUUID(), randomUUID()];
    ids.items.push(item);
    ids.versions.push(versions);
    await q('BEGIN');
    for (const [i, version] of versions.entries()) {
      const proposal = randomUUID();
      await q(
        `INSERT INTO proposals (proposal_id, organisation_id, kind, item_id, base_version_id, changes, reason, origin, proposer_kind, proposer_id, status, idempotency_key, request_hash)
         VALUES ($1, $2, $3, $4, $5, '{}', $6, 'person', 'user', $7, 'approved', $8, 'h')`,
        [
          proposal,
          org,
          i === 0 ? 'create' : 'change',
          item,
          i === 0 ? null : versions[0],
          `why ${title} ${i}`,
          owner,
          proposal,
        ],
      );
      if (i === 0)
        await q(
          `INSERT INTO items (item_id, organisation_id, type, current_version_id, last_reviewed_at) VALUES ($1, $2, 'process', $3, $4)`,
          [item, org, version, approvedAt[n]],
        );
      await q(
        `INSERT INTO item_versions (version_id, organisation_id, item_id, version_number, title, content, owners, sources, proposal_id, approved_by, approved_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, '[{"kind":"system","title":"Web"}]', $8, $9, $10)`,
        [
          version,
          org,
          item,
          i + 1,
          `${title} v${i + 1}`,
          `${title} content`,
          JSON.stringify(
            i === 0
              ? [{ kind: 'user', ref_id: owner }]
              : [{ kind: 'group', ref_id: currentOwners[n] }],
          ),
          proposal,
          owner,
          new Date(Date.parse(approvedAt[n]!) + i * 3_600_000),
        ],
      );
    }
    await q(`UPDATE items SET current_version_id = $1 WHERE item_id = $2`, [versions[1], item]);
    await q('COMMIT');
  }
  const [a, b] = ids.items as [string, string];
  const [va, vb] = ids.versions as [string[], string[]];
  await q(
    `INSERT INTO links (organisation_id, from_item_id, to_item_id, link_type, added_in_version_id) VALUES ($1, $2, $3, 'applies-to', $4)`,
    [org, a, b, va[0]],
  );
  await q(
    `INSERT INTO links (organisation_id, from_item_id, to_item_id, link_type, added_in_version_id, removed_in_version_id) VALUES ($1, $2, $3, 'depends-on', $4, $5)`,
    [org, b, a, vb[0], vb[1]],
  );
  return ids;
}

describe('migrating a U1+U2 database to U3', () => {
  let t: TestDb;
  let ids: Awaited<ReturnType<typeof u2Knowledge>>;
  const env = seedEnv();
  const q = (text: string, p: unknown[] = []) => t.pool('superuser').query(text, p);

  beforeAll(async () => {
    t = await freshDatabase({ migrated: false });
    await u2Database(t, env);
    ids = await u2Knowledge(t);
    await runMigrate({ url: t.url('ce_migrate'), env });
    await runMigrate({ url: t.url('ce_migrate'), env }); // idempotent
  });
  afterAll(() => t.close());

  it('keeps every item, version and link, with the items typed by their built-in type', async () => {
    const { rows } = await q(
      `SELECT i.type, i.status, v.title, v.version_number FROM items i JOIN item_versions v ON v.version_id = i.current_version_id ORDER BY v.title`,
    );
    expect(rows).toEqual([
      { type: 'process', status: 'active', title: 'Expenses v2', version_number: 2 },
      { type: 'process', status: 'active', title: 'Refunds v2', version_number: 2 },
    ]);
    expect((await q('SELECT count(*)::int AS n FROM item_versions')).rows).toEqual([{ n: 4 }]);
    const types = await q(
      `SELECT type_key FROM item_types WHERE organisation_id = $1 AND type_key = 'process'`,
      [ids.org],
    );
    expect(types.rowCount).toBe(1);
  });

  it("fills each version's proposer, reason and review period from what U1 recorded", async () => {
    const { rows } = await q(
      `SELECT proposed_by, reason, review_period_days, type_version, status FROM item_versions WHERE item_id = $1 ORDER BY version_number`,
      [ids.items[0]],
    );
    expect(rows).toEqual([
      {
        proposed_by: ids.owner,
        reason: 'why Expenses 0',
        review_period_days: 30,
        type_version: 1,
        status: 'active',
      },
      {
        proposed_by: ids.owner,
        reason: 'why Expenses 1',
        review_period_days: 30,
        type_version: 1,
        status: 'active',
      },
    ]);
  });

  it('keeps the U1 applies-to link live as a retired built-in type, and times every link', async () => {
    const { rows } = await q(
      `SELECT l.link_type, l.removed_in_version_id IS NULL AS live, l.added_at, l.removed_at, t.status
         FROM links l JOIN link_types t ON t.organisation_id = l.organisation_id AND t.link_type_key = l.link_type
        ORDER BY l.link_type`,
    );
    expect(rows.map((r) => [r.link_type, r.live, r.status])).toEqual([
      ['applies-to', true, 'retired'],
      ['depends-on', false, 'active'],
    ]);
    expect(rows[0]!.added_at.toISOString()).toBe('2026-11-01T10:00:00.000Z');
    expect(rows[1]!.removed_at.toISOString()).toBe('2026-11-02T11:00:00.000Z');
  });

  it('records who last reviewed each item and builds its search row', async () => {
    expect((await q(`SELECT DISTINCT last_reviewed_by FROM items`)).rows).toEqual([
      { last_reviewed_by: ids.owner },
    ]);
    const { rows } = await q(
      `SELECT count(*)::int AS n FROM item_search WHERE document @@ websearch_to_tsquery('english', 'refunds')`,
    );
    expect(rows).toEqual([{ n: 1 }]);
  });

  it('lets every group that already owned items own them still, and leaves other groups alone', async () => {
    const role = async (groupId: string) =>
      (await q(`SELECT role FROM groups WHERE group_id = $1`, [groupId])).rows[0]!.role;
    expect(await role(ids.groups.owners)).toBe('Contributor');
    expect(await role(ids.groups.finance)).toBe('Contributor');
    expect(await role(ids.groups.unused)).toBe('Reader');
  });

  it("raises the seeded Owners group on the seed's upgrade path even when it owns nothing", async () => {
    const { rows } = await q(`SELECT role FROM groups WHERE group_id = $1`, [
      ownersGroupId('globex'),
    ]);
    expect(rows).toEqual([{ role: 'Contributor' }]);
  });

  it('accepts create and change proposals naming those groups as owners, as on a fresh database', async () => {
    const db = createDb(t.url('ce_api'));
    try {
      const admin: Principal = {
        kind: 'user',
        id: ids.owner,
        role: 'Admin',
        organisationId: ids.org,
      };
      const created = await propose(
        db,
        admin,
        {
          kind: 'create',
          reason: 'W7 after the upgrade',
          changes: {
            title: 'Purchase approval',
            type: 'business-rule-or-policy',
            content: 'Two approvals over 1000.',
            owners: [{ kind: 'group', ref_id: ids.groups.owners }],
          },
        },
        { idempotencyKey: randomUUID(), channel: 'web' },
      );
      expect(created.status).toBe('open');
      const refunds = ids.items[1]!;
      const current = (
        await q(`SELECT current_version_id FROM items WHERE item_id = $1`, [refunds])
      ).rows[0]!.current_version_id as string;
      const changed = await propose(
        db,
        admin,
        {
          kind: 'change',
          itemId: refunds,
          baseVersionId: current,
          reason: 'Same owners, new wording',
          changes: {
            content: 'Refund within 30 days.',
            owners: [{ kind: 'group', ref_id: ids.groups.finance }],
          },
        },
        { idempotencyKey: randomUUID(), channel: 'web' },
      );
      expect(changed.status).toBe('open');
    } finally {
      await db.destroy();
    }
  });
});
