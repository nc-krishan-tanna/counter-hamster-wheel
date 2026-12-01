import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshDatabase, type TestDb } from '../../test/postgres.ts';
import { seedOrganisations, type Seeded } from '../../test/fixtures.ts';
import { insertInvitation, insertWorkspace } from './u2-data.ts';

/** Step 4's data model (entities.md): every U2 table and column, with its constraints. */
describe('U2 schema', () => {
  let t: TestDb;
  let s: Seeded;
  beforeAll(async () => {
    t = await freshDatabase();
    s = await seedOrganisations(t);
  });
  afterAll(() => t.close());

  const columns = async (table: string) =>
    (
      await t
        .pool('superuser')
        .query(
          "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 ORDER BY 1",
          [table],
        )
    ).rows.map((r) => r.column_name as string);
  const su = (text: string, params: unknown[] = []) => t.pool('superuser').query(text, params);

  it.each([
    ['organisations', ['status', 'suspended_reason', 'hosting_region', 'setup_completed_at']],
    [
      'organisation_status_changes',
      [
        'status_change_id',
        'organisation_id',
        'operator_id',
        'from_status',
        'to_status',
        'reason',
        'changed_at',
      ],
    ],
    [
      'support_sessions',
      ['support_session_id', 'organisation_id', 'operator_id', 'reason', 'opened_at', 'expires_at'],
    ],
    [
      'support_access_entries',
      [
        'support_access_id',
        'organisation_id',
        'support_session_id',
        'operator_id',
        'subject_ref',
        'reason',
        'opened_at',
      ],
    ],
    ['user', ['deactivated_at', 'erased_at']],
    ['groups', ['role']],
    ['service_accounts', ['purpose', 'created_by', 'created_at']],
    [
      'invitations',
      [
        'invitation_id',
        'organisation_id',
        'email',
        'role',
        'status',
        'invited_by',
        'created_at',
        'expires_at',
        'accepted_user_id',
      ],
    ],
    [
      'chat_workspace_links',
      [
        'chat_workspace_link_id',
        'organisation_id',
        'platform',
        'external_workspace_id',
        'linked_by',
        'linked_at',
      ],
    ],
    [
      'chat_identity_links',
      [
        'chat_identity_link_id',
        'organisation_id',
        'chat_workspace_link_id',
        'external_user_id',
        'email',
        'refreshed_at',
      ],
    ],
    [
      'organisation_settings',
      [
        'settings_id',
        'organisation_id',
        'privacy_preset',
        'security_classifications',
        'sensitive_content_policy',
        'raw_content_retention_days',
        'personal_data_requests',
        'default_review_period_days',
        'logo_ref',
        'primary_colour',
        'updated_by',
        'updated_at',
      ],
    ],
    [
      'admin_activity',
      [
        'entry_id',
        'organisation_id',
        'actor_id',
        'action',
        'subject_ref',
        'changed_fields',
        'occurred_at',
      ],
    ],
    ['rate_limit_counters', ['key', 'window_start', 'count']],
    ['operator_user', ['id', 'email', 'name', 'twoFactorEnabled']],
    ['operator_session', ['id', 'token', 'userId', 'expiresAt']],
    ['operator_account', ['id', 'userId', 'providerId', 'password']],
    ['operator_verification', ['id', 'identifier', 'value']],
    ['operator_two_factor', ['id', 'secret', 'userId']],
  ])('%s has its columns', async (table, expected) => {
    expect(await columns(table)).toEqual(expect.arrayContaining(expected));
  });

  it('allows an organisation to be suspended, and nothing else', async () => {
    await expect(
      su(`UPDATE organisations SET status = 'suspended' WHERE organisation_id = $1`, [
        s.globex.organisationId,
      ]),
    ).resolves.toBeTruthy();
    await su(`UPDATE organisations SET status = 'active' WHERE organisation_id = $1`, [
      s.globex.organisationId,
    ]);
    await expect(su(`UPDATE organisations SET status = 'closed'`)).rejects.toMatchObject({
      code: '23514',
    });
  });

  it('keeps user emails in lower case', async () => {
    await expect(
      su(`UPDATE "user" SET email = 'Owner@acme.example' WHERE id = $1`, [s.acme.ownerId]),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('lets an email have one account on the whole service (FR14.2)', async () => {
    await expect(
      su(
        `INSERT INTO "user" (id, name, email, "emailVerified", organisation_id) VALUES ($1, 'x', $2, true, $3)`,
        [randomUUID(), s.acme.ownerEmail, s.globex.organisationId],
      ),
    ).rejects.toMatchObject({ code: '23505' });
  });

  it('allows one pending invitation per email per organisation', async () => {
    const email = `p-${randomUUID()}@x.example`;
    await insertInvitation(t, s.acme, email);
    await expect(insertInvitation(t, s.acme, email)).rejects.toMatchObject({ code: '23505' });
    await expect(insertInvitation(t, s.acme, email, { status: 'cancelled' })).resolves.toBeTruthy();
    await expect(insertInvitation(t, s.globex, email)).resolves.toBeTruthy();
  });

  it('refuses an invitation email in upper case, or a pending one with no email', async () => {
    await expect(insertInvitation(t, s.acme, 'Upper@x.example')).rejects.toMatchObject({
      code: '23514',
    });
    await expect(
      su(
        `INSERT INTO invitations (organisation_id, email, role, invited_by, expires_at) VALUES ($1, NULL, 'Reader', $2, now())`,
        [s.acme.organisationId, s.acme.ownerId],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('links a chat workspace to one organisation only', async () => {
    const ws = await insertWorkspace(t, s.acme);
    await expect(insertWorkspace(t, s.globex, ws.externalWorkspaceId)).rejects.toMatchObject({
      code: '23505',
    });
    await expect(
      insertWorkspace(t, s.globex, ws.externalWorkspaceId, 'teams'),
    ).resolves.toBeTruthy();
  });

  it('gives groups the Reader role by default and refuses an unknown role', async () => {
    // U3: the seeded Owners group is a Contributor group so it may own items (BR5.1); a group
    // created without a role is still a Reader group.
    const { rows } = await su(
      `INSERT INTO groups (organisation_id, name) VALUES ($1, 'Defaulted') RETURNING role`,
      [s.acme.organisationId],
    );
    expect(rows).toEqual([{ role: 'Reader' }]);
    await expect(su(`UPDATE groups SET role = 'Owner'`)).rejects.toMatchObject({ code: '23514' });
  });

  it('creates default settings for every existing organisation (BR5.2)', async () => {
    const { rows } = await su(
      `SELECT privacy_preset, personal_data_requests, default_review_period_days, sensitive_content_policy, raw_content_retention_days
         FROM organisation_settings WHERE organisation_id = $1`,
      [s.acme.organisationId],
    );
    expect(rows).toEqual([
      {
        privacy_preset: 'none',
        personal_data_requests: false,
        default_review_period_days: 90,
        sensitive_content_policy: 'keep-raw-admin-only',
        raw_content_retention_days: null,
      },
    ]);
  });

  it('refuses a review period outside 1 to 3650 days and an unknown Admin action', async () => {
    await expect(
      su('UPDATE organisation_settings SET default_review_period_days = 0'),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      su(
        `INSERT INTO admin_activity (organisation_id, actor_id, action, subject_ref) VALUES ($1, $2, 'rename-org', 'x')`,
        [s.acme.organisationId, s.acme.ownerId],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('stores rate-limit keys as hashes only, never a plain email', async () => {
    await expect(
      su(
        `INSERT INTO rate_limit_counters (key, window_start, count) VALUES ('someone@x.example', now(), 1)`,
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('refuses a status change reason longer than 500 characters', async () => {
    await expect(
      su(
        `INSERT INTO organisation_status_changes (organisation_id, operator_id, from_status, to_status, reason)
         VALUES ($1, 'nobody', 'active', 'suspended', repeat('x', 501))`,
        [s.acme.organisationId],
      ),
    ).rejects.toMatchObject({ code: expect.stringMatching(/^23/) });
  });

  it('indexes the Admin activity and support log pages newest first (NFR2.3)', async () => {
    const { rows } = await su(
      "SELECT indexdef FROM pg_indexes WHERE tablename IN ('admin_activity', 'support_access_entries') ORDER BY 1",
    );
    const defs = rows.map((r) => r.indexdef as string).join('\n');
    expect(defs).toContain('(organisation_id, occurred_at DESC, entry_id)');
    expect(defs).toContain('(organisation_id, opened_at DESC, support_access_id)');
  });
});
