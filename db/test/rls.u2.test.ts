import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshDatabase, type TestDb } from '../../test/postgres.ts';
import { seedOrganisations, type Seeded } from '../../test/fixtures.ts';
import { insertOneOfEach, insertOperator, U2_ORGANISATION_TABLES } from './u2-data.ts';

/** NFR14.1: every U2 organisation table is limited to the organisation set on the connection. */
describe('U2 row-level security', () => {
  let t: TestDb;
  let s: Seeded;
  let globexRows: Awaited<ReturnType<typeof insertOneOfEach>>;

  beforeAll(async () => {
    t = await freshDatabase();
    s = await seedOrganisations(t);
    const operator = await insertOperator(t);
    await insertOneOfEach(t, s.acme, operator);
    globexRows = await insertOneOfEach(t, s.globex, operator);
  });
  afterAll(() => t.close());

  /** Runs statements as ce_api in one rolled-back transaction with `organisationId` set. */
  async function asApi<T>(
    organisationId: string,
    fn: (q: (text: string, p?: unknown[]) => Promise<{ rows: T[] }>) => Promise<void>,
  ) {
    const client = await t.pool('ce_api').connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.organisation_id', $1, true)", [organisationId]);
      await fn((text, p) => client.query(text, p) as unknown as Promise<{ rows: T[] }>);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  }

  it.each(U2_ORGANISATION_TABLES)('%s has row-level security on', async (table) => {
    const { rows } = await t
      .pool('superuser')
      .query("SELECT rowsecurity FROM pg_tables WHERE schemaname = 'public' AND tablename = $1", [
        table,
      ]);
    expect(rows).toEqual([{ rowsecurity: true }]);
  });

  it.each(U2_ORGANISATION_TABLES)('%s returns no row of organisation B to A', async (table) => {
    await asApi<{ organisation_id: string }>(s.acme.organisationId, async (q) => {
      const { rows } = await q(`SELECT organisation_id FROM ${table}`);
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((r) => r.organisation_id === s.acme.organisationId)).toBe(true);
    });
  });

  it('returns nothing at all with no organisation set', async () => {
    for (const table of U2_ORGANISATION_TABLES) {
      const { rows } = await t.pool('ce_api').query(`SELECT 1 FROM ${table}`);
      expect(rows, table).toEqual([]);
    }
  });

  const insertsWithB: [string, string, (s: Seeded) => unknown[]][] = [
    [
      'invitations',
      `INSERT INTO invitations (organisation_id, email, role, invited_by, expires_at) VALUES ($1, 'b@x.example', 'Reader', $2, now())`,
      (s) => [s.globex.organisationId, s.globex.ownerId],
    ],
    [
      'chat_workspace_links',
      `INSERT INTO chat_workspace_links (organisation_id, platform, external_workspace_id, linked_by) VALUES ($1, 'slack', 'TB-new', $2)`,
      (s) => [s.globex.organisationId, s.globex.ownerId],
    ],
    [
      'admin_activity',
      `INSERT INTO admin_activity (organisation_id, actor_id, action, subject_ref) VALUES ($1, $2, 'invite', 'x')`,
      (s) => [s.globex.organisationId, s.globex.ownerId],
    ],
    [
      'organisation_status_changes',
      `INSERT INTO organisation_status_changes (organisation_id, operator_id, from_status, to_status, reason) VALUES ($1, 'op', 'active', 'suspended', 'r')`,
      (s) => [s.globex.organisationId],
    ],
    [
      'support_sessions',
      `INSERT INTO support_sessions (organisation_id, operator_id, reason, expires_at) VALUES ($1, 'op', 'r', now() + interval '1 hour')`,
      (s) => [s.globex.organisationId],
    ],
    [
      'organisation_settings',
      `INSERT INTO organisation_settings (organisation_id) VALUES ($1)`,
      (s) => [s.globex.organisationId],
    ],
  ];

  it.each(insertsWithB)(
    '%s refuses an insert with B id while A is set',
    async (_t, text, params) => {
      await expect(
        asApi(s.acme.organisationId, async (q) => {
          await q(text, params(s));
        }),
      ).rejects.toMatchObject({ code: '42501' });
    },
  );

  it("support_access_entries and chat_identity_links refuse rows pointing at B's parents", async () => {
    await expect(
      asApi(s.acme.organisationId, async (q) => {
        await q(
          `INSERT INTO support_access_entries (organisation_id, support_session_id, operator_id, subject_ref, reason) VALUES ($1, $2, 'op', 'x', 'r')`,
          [s.globex.organisationId, globexRows.session],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      asApi(s.acme.organisationId, async (q) => {
        await q(
          `INSERT INTO chat_identity_links (organisation_id, chat_workspace_link_id, external_user_id, email) VALUES ($1, $2, 'U9', 'x@x.example')`,
          [s.globex.organisationId, globexRows.workspace],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });
  });
});
