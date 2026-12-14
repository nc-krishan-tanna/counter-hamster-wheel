import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshDatabase, type TestDb } from '../../test/postgres.ts';
import { insertApprovedItem, seedOrganisations, type Seeded } from '../../test/fixtures.ts';

/** U6 entities.md and security-design.md: the eight new tables, their grants and the widened checks. */
const TABLES = [
  'approval_parties',
  'approvals',
  'change_requests',
  'supports',
  'reassessment_links',
  'drafts',
  'gap_requests',
  'support_settings',
] as const;
const INSERT_ONLY = ['approvals', 'change_requests', 'supports', 'decisions'] as const;

describe('U6 proposal workflow schema', () => {
  let t: TestDb;
  let s: Seeded;
  let proposalId: string;
  let approvalId: string;

  const su = (text: string, params: unknown[] = []) => t.pool('superuser').query(text, params);

  beforeAll(async () => {
    t = await freshDatabase();
    s = await seedOrganisations(t);
    const item = await insertApprovedItem(t, s.acme);
    const org = s.acme.organisationId;
    const user = s.acme.ownerId;
    proposalId = randomUUID();
    await su(
      `INSERT INTO proposals (proposal_id, organisation_id, kind, item_id, base_version_id, changes, reason, origin, proposer_kind, proposer_id, idempotency_key, request_hash)
       VALUES ($1, $2, 'change', $3, $4, '{}', 'r', 'person', 'user', $5, gen_random_uuid()::text, 'h')`,
      [proposalId, org, item.itemId, item.versionId, user],
    );
    approvalId = randomUUID();
    await su(
      `INSERT INTO approvals (approval_id, organisation_id, proposal_id, revision, approver_id) VALUES ($1, $2, $3, 1, $4)`,
      [approvalId, org, proposalId, user],
    );
    await su(
      `INSERT INTO approval_parties (organisation_id, proposal_id, revision, item_id, owner_kind, owner_ref) VALUES ($1, $2, 1, $3, 'user', $4)`,
      [org, proposalId, item.itemId, user],
    );
    await su(
      `INSERT INTO change_requests (organisation_id, proposal_id, revision, requested_by, reason) VALUES ($1, $2, 1, $3, 'why')`,
      [org, proposalId, user],
    );
    await su(
      `INSERT INTO supports (organisation_id, proposal_id, user_id, role_at_support) VALUES ($1, $2, $3, 'admin')`,
      [org, proposalId, user],
    );
    await su(
      `INSERT INTO reassessment_links (organisation_id, original_proposal_id, context_item_id, reassess_proposal_id) VALUES ($1, $2, $3, $2)`,
      [org, proposalId, item.itemId],
    );
    await su(
      `INSERT INTO drafts (organisation_id, user_id, kind, changes) VALUES ($1, $2, 'create', '{}')`,
      [org, user],
    );
    await su(
      `INSERT INTO gap_requests (organisation_id, raised_by, question, idempotency_key) VALUES ($1, $2, 'q?', 'k1')`,
      [org, user],
    );
    await su(`INSERT INTO support_settings (organisation_id) VALUES ($1)`, [org]);
  });
  afterAll(() => t.close());

  async function as(
    role: 'ce_api' | 'ce_worker',
    organisationId: string,
    text: string,
    p: unknown[] = [],
  ) {
    const client = await t.pool(role).connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.organisation_id', $1, true)", [organisationId]);
      return await client.query(text, p);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  }

  it.each(TABLES)('%s has an organisation column and row-level security', async (table) => {
    const { rows } = await su(
      `SELECT t.rowsecurity, (SELECT count(*) FROM information_schema.columns c
         WHERE c.table_name = t.tablename AND c.column_name = 'organisation_id')::int AS has_org
         FROM pg_tables t WHERE t.schemaname = 'public' AND t.tablename = $1`,
      [table],
    );
    expect(rows).toEqual([{ rowsecurity: true, has_org: 1 }]);
  });

  it.each(TABLES)("%s: organisation B cannot read or write A's rows", async (table) => {
    const seen = await as('ce_api', s.globex.organisationId, `SELECT 1 FROM ${table}`);
    expect(seen.rowCount).toBe(0);
    const own = await as('ce_api', s.acme.organisationId, `SELECT 1 FROM ${table}`);
    expect(own.rowCount).toBeGreaterThan(0);
    // The organisation is in every row: B cannot write a row that says it is A's.
    await expect(
      as(
        'ce_api',
        s.globex.organisationId,
        `INSERT INTO support_settings (organisation_id) VALUES ($1)`,
        [s.acme.organisationId],
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it.each(TABLES)('ce_worker has no grant on %s', async (table) => {
    await expect(t.pool('ce_worker').query(`SELECT 1 FROM ${table}`)).rejects.toMatchObject({
      code: '42501',
    });
  });

  it.each(INSERT_ONLY)(
    '%s refuses UPDATE and DELETE and carries the insert-only triggers',
    async (table) => {
      await expect(
        as(
          'ce_api',
          s.acme.organisationId,
          `UPDATE ${table} SET organisation_id = organisation_id`,
        ),
      ).rejects.toMatchObject({ code: '42501' });
      await expect(
        as('ce_api', s.acme.organisationId, `DELETE FROM ${table}`),
      ).rejects.toMatchObject({ code: '42501' });
      const { rows } = await su(
        `SELECT tgname FROM pg_trigger WHERE tgrelid = $1::regclass AND NOT tgisinternal ORDER BY 1`,
        [table],
      );
      expect(rows.map((r) => r.tgname)).toEqual(
        expect.arrayContaining(['insert_only', 'insert_only_truncate']),
      );
    },
  );

  it('approval_parties and drafts allow the writes the design lists', async () => {
    const org = s.acme.organisationId;
    await expect(
      as('ce_api', org, `UPDATE approval_parties SET satisfied_by_approval_id = $1`, [approvalId]),
    ).resolves.toBeDefined();
    await expect(as('ce_api', org, `DELETE FROM approval_parties`)).resolves.toBeDefined();
    await expect(as('ce_api', org, `UPDATE drafts SET reason = 'x'`)).resolves.toBeDefined();
    await expect(as('ce_api', org, `DELETE FROM drafts`)).resolves.toBeDefined();
    await expect(
      as('ce_api', org, `UPDATE approval_parties SET owner_kind = 'pool'`),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      as('ce_api', org, `UPDATE gap_requests SET status = 'dismissed', resolution_reason = 'no'`),
    ).resolves.toBeDefined();
    await expect(
      as('ce_api', org, `UPDATE gap_requests SET question = 'other'`),
    ).rejects.toMatchObject({
      code: '42501',
    });
  });

  it('proposals accepts the new statuses, kinds, origins and proposer kind and refuses others', async () => {
    const org = s.acme.organisationId;
    const insert = (over: Record<string, string>) => {
      const v = {
        status: 'open',
        kind: 'reassess',
        origin: 'system',
        proposer_kind: 'system',
        ...over,
      };
      return as(
        'ce_api',
        org,
        `INSERT INTO proposals (organisation_id, kind, item_id, base_version_id, changes, reason, origin, proposer_kind, proposer_id, status, idempotency_key, request_hash)
         SELECT $1, $2, item_id, base_version_id, '{}', 'r', $3, $4, 'system', $5, gen_random_uuid()::text, 'h' FROM proposals WHERE proposal_id = $6`,
        [org, v.kind, v.origin, v.proposer_kind, v.status, proposalId],
      );
    };
    for (const status of ['changes-requested', 'withdrawn'])
      await expect(insert({ status })).resolves.toBeDefined();
    await expect(insert({ origin: 'extraction', proposer_kind: 'user' })).resolves.toBeDefined();
    await expect(insert({ status: 'weird' })).rejects.toMatchObject({ code: '23514' });
    await expect(insert({ kind: 'delete' })).rejects.toMatchObject({ code: '23514' });
    await expect(insert({ origin: 'robot' })).rejects.toMatchObject({ code: '23514' });
  });

  it('decisions accept the withdrawn outcome and carry capacity and override', async () => {
    const { rows } = await su(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'decisions' AND column_name IN ('capacity','is_override')`,
    );
    expect(rows).toHaveLength(2);
    await expect(
      su(
        `INSERT INTO decisions (organisation_id, proposal_id, decider_id, outcome, capacity) VALUES ($1, $2, $3, 'withdrawn', 'weird')`,
        [s.acme.organisationId, proposalId, s.acme.ownerId],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('ce_api may update only the listed proposals columns', async () => {
    const org = s.acme.organisationId;
    for (const col of [
      'revision = 2',
      "assessment = '{}'",
      'assessment_revision = 1',
      'updated_at = now()',
      `changes = '{}'`,
    ])
      await expect(as('ce_api', org, `UPDATE proposals SET ${col}`)).resolves.toBeDefined();
    for (const col of ["proposer_id = 'x'", "kind = 'change'", "origin = 'person'"])
      await expect(as('ce_api', org, `UPDATE proposals SET ${col}`)).rejects.toMatchObject({
        code: '42501',
      });
  });

  it('item_versions.owners may be empty only for a version one (an approved create)', async () => {
    const fixture = await insertApprovedItem(t, s.acme, { owners: [] });
    const { rows } = await su(
      `SELECT jsonb_array_length(owners) AS n FROM item_versions WHERE version_id = $1`,
      [fixture.versionId],
    );
    expect(rows[0]!.n).toBe(0);
    const second = randomUUID();
    await expect(
      su(
        `INSERT INTO item_versions (version_id, organisation_id, item_id, version_number, title, content, owners, sources, proposal_id, approved_by, approved_at)
         SELECT $1, organisation_id, item_id, 2, 't', 'c', '[]', '[{"kind":"system","title":"x"}]', $2, approved_by, now() FROM item_versions WHERE version_id = $3`,
        [second, fixture.proposalId, fixture.versionId],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('has each index of the performance design', async () => {
    const { rows } = await su(
      `SELECT tablename, indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename IN
       ('proposals','approval_parties','approvals','supports','change_requests','drafts','gap_requests')`,
    );
    const has = (table: string, ...needles: string[]) =>
      rows.some(
        (r) => r.tablename === table && needles.every((n) => (r.indexdef as string).includes(n)),
      );
    expect(has('proposals', 'organisation_id, created_at DESC, proposal_id')).toBe(true);
    expect(has('proposals', 'organisation_id, status')).toBe(true);
    expect(has('proposals', 'organisation_id, proposer_id, status')).toBe(true);
    expect(
      has(
        'approval_parties',
        'organisation_id, owner_kind, owner_ref',
        'satisfied_by_approval_id IS NULL',
      ),
    ).toBe(true);
    expect(has('approval_parties', 'organisation_id, proposal_id, revision')).toBe(true);
    expect(has('approvals', 'UNIQUE', 'proposal_id, revision, approver_id')).toBe(true);
    expect(has('supports', 'UNIQUE', 'proposal_id, user_id')).toBe(true);
    expect(has('change_requests', 'proposal_id, revision')).toBe(true);
    expect(has('drafts', 'organisation_id, user_id, updated_at')).toBe(true);
    expect(has('gap_requests', 'organisation_id, status, created_at')).toBe(true);
  });
});
