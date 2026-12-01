/**
 * Rows for U2's database tests, inserted as the superuser (which row-level security does not
 * limit), so each test arranges both organisations' data before acting as a product role.
 */
import { randomUUID } from 'node:crypto';
import type { TestDb } from '../../test/postgres.ts';
import type { SeededOrg } from '../../test/fixtures.ts';

const su = (t: TestDb) => t.pool('superuser');

/** NFR14.1: the U2 tables that hold an organisation's data, each under row-level security. */
export const U2_ORGANISATION_TABLES = [
  'invitations',
  'chat_workspace_links',
  'chat_identity_links',
  'organisation_settings',
  'admin_activity',
  'organisation_status_changes',
  'support_sessions',
  'support_access_entries',
] as const;

export async function insertOperator(t: TestDb, email = `op-${randomUUID()}@ops.example`) {
  const id = randomUUID();
  await su(t).query(
    `INSERT INTO operator_user (id, name, email, "emailVerified", "twoFactorEnabled") VALUES ($1, 'Operator', $2, true, true)`,
    [id, email],
  );
  return id;
}

export async function insertInvitation(
  t: TestDb,
  org: SeededOrg,
  email: string,
  fields: { status?: string; expiresAt?: Date } = {},
) {
  const { rows } = await su(t).query(
    `INSERT INTO invitations (organisation_id, email, role, status, invited_by, expires_at)
     VALUES ($1, $2, 'Reader', $3, $4, $5) RETURNING invitation_id`,
    [
      org.organisationId,
      email,
      fields.status ?? 'pending',
      org.ownerId,
      fields.expiresAt ?? new Date(Date.now() + 7 * 86_400_000),
    ],
  );
  return rows[0].invitation_id as string;
}

export async function insertWorkspace(
  t: TestDb,
  org: SeededOrg,
  externalWorkspaceId = `T${randomUUID()}`,
  platform = 'slack',
) {
  const { rows } = await su(t).query(
    `INSERT INTO chat_workspace_links (organisation_id, platform, external_workspace_id, linked_by)
     VALUES ($1, $2, $3, $4) RETURNING chat_workspace_link_id`,
    [org.organisationId, platform, externalWorkspaceId, org.ownerId],
  );
  return { linkId: rows[0].chat_workspace_link_id as string, externalWorkspaceId, platform };
}

export async function insertSupportSession(
  t: TestDb,
  org: SeededOrg,
  operatorId: string,
  expiresAt = new Date(Date.now() + 3_600_000),
) {
  const { rows } = await su(t).query(
    `INSERT INTO support_sessions (organisation_id, operator_id, reason, opened_at, expires_at)
     VALUES ($1, $2, 'Customer asked for help', $3, $4) RETURNING support_session_id`,
    [org.organisationId, operatorId, new Date(expiresAt.getTime() - 3_600_000), expiresAt],
  );
  return rows[0].support_session_id as string;
}

/** One row in every U2 organisation table for `org`; returns each table's row id. */
export async function insertOneOfEach(t: TestDb, org: SeededOrg, operatorId: string) {
  const invitation = await insertInvitation(t, org, `invited-${randomUUID()}@x.example`);
  const ws = await insertWorkspace(t, org);
  const q = (text: string, params: unknown[]) => su(t).query(text, params);
  await q(
    `INSERT INTO chat_identity_links (organisation_id, chat_workspace_link_id, external_user_id, email)
     VALUES ($1, $2, 'U1', 'chat@x.example')`,
    [org.organisationId, ws.linkId],
  );
  await q(
    `INSERT INTO admin_activity (organisation_id, actor_id, action, subject_ref) VALUES ($1, $2, 'invite', $3)`,
    [org.organisationId, org.ownerId, `invitation:${invitation}`],
  );
  await q(
    `INSERT INTO organisation_status_changes (organisation_id, operator_id, from_status, to_status, reason)
     VALUES ($1, $2, 'active', 'suspended', 'test')`,
    [org.organisationId, operatorId],
  );
  const session = await insertSupportSession(t, org, operatorId);
  await q(
    `INSERT INTO support_access_entries (organisation_id, support_session_id, operator_id, subject_ref, reason)
     VALUES ($1, $2, $3, 'search', 'test')`,
    [org.organisationId, session, operatorId],
  );
  await q(
    `INSERT INTO organisation_settings (organisation_id) VALUES ($1) ON CONFLICT (organisation_id) DO NOTHING`,
    [org.organisationId],
  );
  return { invitation, workspace: ws.linkId, session };
}
