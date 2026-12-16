/**
 * IdentityAccess data access. Every function runs on a transaction from `withOrganisation`, so
 * row-level security limits it to one organisation; the Better Auth tables (`user`, `session`,
 * `account`) are outside row-level security, so reads of them filter on the organisation too.
 */
import { sql } from 'kysely';
import type { InvitationStatus, Role } from '@ce/db/schema';
import type { OrgTransaction } from '../db/with-organisation.ts';
import { currentOrganisation } from '../repo/current-organisation.ts';

// ---------- people ----------

export interface PrincipalRecord {
  status: string;
  role: string;
  groupRoles: string[];
}

/** One indexed query: status, own role and the roles of every group the person is in (NFR2.1). */
export async function principalRecord(
  trx: OrgTransaction,
  userId: string,
): Promise<PrincipalRecord | undefined> {
  const row = await trx
    .selectFrom('user as u')
    .leftJoin('group_members as m', (j) =>
      j.onRef('m.user_id', '=', 'u.id').onRef('m.organisation_id', '=', 'u.organisation_id'),
    )
    .leftJoin('groups as g', 'g.group_id', 'm.group_id')
    .select([
      'u.status',
      'u.role',
      sql<string[]>`coalesce(array_agg(g.role) FILTER (WHERE g.role IS NOT NULL), '{}')`.as(
        'groupRoles',
      ),
    ])
    .where('u.id', '=', userId)
    .where('u.organisation_id', '=', currentOrganisation())
    .groupBy(['u.id', 'u.status', 'u.role'])
    .executeTakeFirst();
  return row && { status: row.status, role: row.role, groupRoles: [...row.groupRoles].sort() };
}

export interface UserRow {
  userId: string;
  name: string;
  email: string;
  role: string;
  status: string;
  deactivatedAt: Date | null;
  erasedAt: Date | null;
}

const userColumns = [
  'id as userId',
  'name',
  'email',
  'role',
  'status',
  'deactivated_at as deactivatedAt',
  'erased_at as erasedAt',
] as const;

export async function listUsers(trx: OrgTransaction, o: { limit: number; after?: string }) {
  let q = trx
    .selectFrom('user')
    .select(userColumns)
    .where('organisation_id', '=', currentOrganisation())
    .orderBy('id')
    .limit(o.limit);
  if (o.after) q = q.where('id', '>', o.after);
  return q.execute() as Promise<UserRow[]>;
}

export async function getUser(trx: OrgTransaction, userId: string) {
  return trx
    .selectFrom('user')
    .select(userColumns)
    .where('id', '=', userId)
    .where('organisation_id', '=', currentOrganisation())
    .executeTakeFirst() as Promise<UserRow | undefined>;
}

/** This organisation's account for an email (stored lower case). */
export async function userByEmail(trx: OrgTransaction, email: string) {
  return trx
    .selectFrom('user')
    .select(userColumns)
    .where('email', '=', email.toLowerCase())
    .where('organisation_id', '=', currentOrganisation())
    .executeTakeFirst() as Promise<UserRow | undefined>;
}

export async function updateUser(
  trx: OrgTransaction,
  userId: string,
  set: {
    role?: string;
    status?: string;
    deactivated_at?: Date | null;
    erased_at?: Date;
    name?: string;
    email?: string;
  },
) {
  await trx
    .updateTable('user')
    .set({ ...set, updatedAt: new Date() })
    .where('id', '=', userId)
    .where('organisation_id', '=', currentOrganisation())
    .execute();
}

/** Active people whose own role is Admin, other than `exceptUserId` (BR3.2). */
export async function countActiveOwnAdmins(trx: OrgTransaction, exceptUserId?: string) {
  let q = trx
    .selectFrom('user')
    .select((eb) => eb.fn.countAll<string>().as('n'))
    .where('organisation_id', '=', currentOrganisation())
    .where('role', '=', 'Admin')
    .where('status', '=', 'active');
  if (exceptUserId) q = q.where('id', '<>', exceptUserId);
  return Number((await q.executeTakeFirstOrThrow()).n);
}

/** Active people whose effective role (BR2.2) is Approver or Admin (BR2.6). */
export async function approverIds(trx: OrgTransaction): Promise<string[]> {
  const { rows } = await sql<{ id: string }>`
    SELECT u.id FROM "user" u
     WHERE u.organisation_id = ${currentOrganisation()} AND u.status = 'active'
       AND (u.role IN ('Approver', 'Admin') OR EXISTS (
             SELECT 1 FROM group_members m JOIN groups g ON g.group_id = m.group_id
              WHERE m.user_id = u.id AND g.role IN ('Approver', 'Admin')))
     ORDER BY u.id
  `.execute(trx);
  return rows.map((r) => r.id);
}

/** Active Admins by own role, for notices (BR7.7). */
export async function activeAdminIds(trx: OrgTransaction): Promise<string[]> {
  const rows = await trx
    .selectFrom('user')
    .select('id')
    .where('organisation_id', '=', currentOrganisation())
    .where('role', '=', 'Admin')
    .where('status', '=', 'active')
    .orderBy('id')
    .execute();
  return rows.map((r) => r.id);
}

/** Ends every session of the person (BR3.4); Better Auth's own table, in this transaction. */
export async function deleteSessions(trx: OrgTransaction, userId: string) {
  await trx.deleteFrom('session').where('userId', '=', userId).execute();
}

export async function deleteAccounts(trx: OrgTransaction, userId: string) {
  await trx.deleteFrom('account').where('userId', '=', userId).execute();
}

// ---------- invitations ----------

export interface InvitationRow {
  invitationId: string;
  email: string | null;
  role: string;
  status: InvitationStatus;
  invitedBy: string;
  createdAt: Date;
  expiresAt: Date;
  acceptedUserId: string | null;
}

const invitationColumns = [
  'invitation_id as invitationId',
  'email',
  'role',
  'status',
  'invited_by as invitedBy',
  'created_at as createdAt',
  'expires_at as expiresAt',
  'accepted_user_id as acceptedUserId',
] as const;

export async function insertInvitation(
  trx: OrgTransaction,
  i: { email: string; role: Role; invitedBy: string; expiresAt: Date },
): Promise<InvitationRow> {
  return trx
    .insertInto('invitations')
    .values({
      organisation_id: currentOrganisation(),
      email: i.email.toLowerCase(),
      role: i.role,
      invited_by: i.invitedBy,
      expires_at: i.expiresAt,
    })
    .returning(invitationColumns)
    .executeTakeFirstOrThrow();
}

export async function findInvitation(trx: OrgTransaction, invitationId: string) {
  return trx
    .selectFrom('invitations')
    .select(invitationColumns)
    .where('invitation_id', '=', invitationId)
    .executeTakeFirst();
}

/** The pending invitation for an email that is still unexpired at `now` (BR1.3, BR3.1). */
export async function pendingInvitationFor(trx: OrgTransaction, email: string, now: Date) {
  return trx
    .selectFrom('invitations')
    .select(invitationColumns)
    .where('email', '=', email.toLowerCase())
    .where('status', '=', 'pending')
    .where('expires_at', '>', now)
    .executeTakeFirst();
}

/** Cancels this organisation's pending invitation for an email, if any (one pending per email). */
export async function cancelPendingInvitation(trx: OrgTransaction, email: string) {
  await trx
    .updateTable('invitations')
    .set({ status: 'cancelled' })
    .where('email', '=', email.toLowerCase())
    .where('status', '=', 'pending')
    .execute();
}

export async function updateInvitation(
  trx: OrgTransaction,
  invitationId: string,
  set: { status?: InvitationStatus; expiresAt?: Date; acceptedUserId?: string },
) {
  return trx
    .updateTable('invitations')
    .set({
      ...(set.status ? { status: set.status } : {}),
      ...(set.expiresAt ? { expires_at: set.expiresAt } : {}),
      ...(set.acceptedUserId ? { accepted_user_id: set.acceptedUserId } : {}),
    })
    .where('invitation_id', '=', invitationId)
    .returning(invitationColumns)
    .executeTakeFirst();
}

export async function invitationsForEmail(trx: OrgTransaction, email: string) {
  return trx
    .selectFrom('invitations')
    .select(invitationColumns)
    .where('email', '=', email.toLowerCase())
    .orderBy('created_at')
    .execute();
}

/** Erasure (BR3.7): no invitation in this organisation keeps the address. */
export async function clearInvitationEmails(trx: OrgTransaction, email: string) {
  await trx
    .updateTable('invitations')
    .set({
      email: null,
      status: sql`CASE WHEN status = 'pending' THEN 'cancelled' ELSE status END`,
    })
    .where('email', '=', email.toLowerCase())
    .execute();
}

// ---------- groups ----------

export interface GroupRow {
  groupId: string;
  name: string;
  role: string;
  memberUserIds: string[];
}

export async function listGroups(trx: OrgTransaction): Promise<GroupRow[]> {
  const rows = await trx
    .selectFrom('groups as g')
    .leftJoin('group_members as m', 'm.group_id', 'g.group_id')
    .select([
      'g.group_id as groupId',
      'g.name',
      'g.role',
      sql<
        string[]
      >`coalesce(array_agg(m.user_id ORDER BY m.user_id) FILTER (WHERE m.user_id IS NOT NULL), '{}')`.as(
        'memberUserIds',
      ),
    ])
    .groupBy(['g.group_id', 'g.name', 'g.role'])
    .orderBy('g.name')
    .execute();
  return rows.map((r) => ({ ...r, memberUserIds: [...r.memberUserIds] }));
}

export async function getGroup(trx: OrgTransaction, groupId: string) {
  return (await listGroups(trx)).find((g) => g.groupId === groupId);
}

export async function insertGroup(trx: OrgTransaction, g: { name: string; role: Role }) {
  return trx
    .insertInto('groups')
    .values({ organisation_id: currentOrganisation(), name: g.name, role: g.role })
    .returning(['group_id as groupId', 'name', 'role'])
    .executeTakeFirstOrThrow();
}

export async function updateGroup(
  trx: OrgTransaction,
  groupId: string,
  set: { name?: string; role?: Role },
) {
  if (!set.name && !set.role) return;
  await trx.updateTable('groups').set(set).where('group_id', '=', groupId).execute();
}

/** Deletes the group and its memberships; false when there is no such group here. */
export async function deleteGroup(trx: OrgTransaction, groupId: string): Promise<boolean> {
  await trx.deleteFrom('group_members').where('group_id', '=', groupId).execute();
  const result = await trx.deleteFrom('groups').where('group_id', '=', groupId).executeTakeFirst();
  return Number(result.numDeletedRows) > 0;
}

export async function addGroupMembers(trx: OrgTransaction, groupId: string, userIds: string[]) {
  if (userIds.length === 0) return;
  await trx
    .insertInto('group_members')
    .values(
      userIds.map((user_id) => ({
        organisation_id: currentOrganisation(),
        group_id: groupId,
        user_id,
      })),
    )
    .onConflict((oc) => oc.doNothing())
    .execute();
}

export async function removeGroupMembers(trx: OrgTransaction, groupId: string, userIds: string[]) {
  if (userIds.length === 0) return;
  await trx
    .deleteFrom('group_members')
    .where('group_id', '=', groupId)
    .where('user_id', 'in', userIds)
    .execute();
}

/** Group ids the person belongs to (export, BR3.6). */
export async function groupIdsOf(trx: OrgTransaction, userId: string) {
  const rows = await trx
    .selectFrom('group_members')
    .select('group_id')
    .where('user_id', '=', userId)
    .execute();
  return rows.map((r) => r.group_id);
}

// ---------- service accounts ----------

export interface ServiceAccountRow {
  serviceAccountId: string;
  name: string;
  role: string;
  status: string;
  purpose: 'agent' | 'extraction';
  createdBy: string | null;
  apiKeyId: string;
  createdAt: Date;
}

const serviceAccountColumns = [
  'service_account_id as serviceAccountId',
  'name',
  'role',
  'status',
  'purpose',
  'created_by as createdBy',
  'api_key_id as apiKeyId',
  'created_at as createdAt',
] as const;

export async function insertServiceAccount(
  trx: OrgTransaction,
  a: {
    serviceAccountId: string;
    name: string;
    role: 'Reader' | 'Contributor';
    apiKeyId: string;
    createdBy: string;
  },
) {
  await trx
    .insertInto('service_accounts')
    .values({
      service_account_id: a.serviceAccountId,
      organisation_id: currentOrganisation(),
      name: a.name,
      role: a.role,
      api_key_id: a.apiKeyId,
      created_by: a.createdBy,
    })
    .execute();
}

export async function getServiceAccount(trx: OrgTransaction, serviceAccountId: string) {
  return trx
    .selectFrom('service_accounts')
    .select(serviceAccountColumns)
    .where('service_account_id', '=', serviceAccountId)
    .executeTakeFirst() as Promise<ServiceAccountRow | undefined>;
}

/**
 * U15 BR4.1: the organisation's agent accounts for Settings, active first then newest, at most 200,
 * with the creator's name (Better Auth's "user" sits outside row-level security, so the join is
 * held to this organisation). Never the key.
 */
export async function listAgentAccounts(trx: OrgTransaction) {
  return trx
    .selectFrom('service_accounts as s')
    .leftJoin('user as u', (j) =>
      j.onRef('u.id', '=', 's.created_by').on('u.organisation_id', '=', currentOrganisation()),
    )
    .select([
      's.service_account_id as serviceAccountId',
      's.name',
      's.role',
      's.status',
      's.created_at as createdAt',
      'u.name as createdBy',
    ])
    .where('s.purpose', '=', 'agent')
    .orderBy(sql`s.status = 'active'`, 'desc')
    .orderBy('s.created_at', 'desc')
    .limit(200)
    .execute();
}

/** Sets the status; returns the account's key id, or undefined when there is no such account here. */
export async function setServiceAccountStatus(
  trx: OrgTransaction,
  serviceAccountId: string,
  status: 'active' | 'deactivated',
) {
  const row = await trx
    .updateTable('service_accounts')
    .set({ status })
    .where('service_account_id', '=', serviceAccountId)
    .returning('api_key_id as apiKeyId')
    .executeTakeFirst();
  return row && { apiKeyId: row.apiKeyId };
}

/** The organisation's extraction account (BR6.2), which the worker acts as. */
export async function extractionAccount(trx: OrgTransaction) {
  return trx
    .selectFrom('service_accounts')
    .select(serviceAccountColumns)
    .where('purpose', '=', 'extraction')
    .executeTakeFirst() as Promise<ServiceAccountRow | undefined>;
}

// ---------- chat links ----------

export async function insertWorkspaceLink(
  trx: OrgTransaction,
  w: { platform: 'slack' | 'teams'; externalWorkspaceId: string; linkedBy: string },
) {
  return trx
    .insertInto('chat_workspace_links')
    .values({
      organisation_id: currentOrganisation(),
      platform: w.platform,
      external_workspace_id: w.externalWorkspaceId,
      linked_by: w.linkedBy,
    })
    .returning([
      'chat_workspace_link_id as chatWorkspaceLinkId',
      'platform',
      'external_workspace_id as externalWorkspaceId',
      'linked_at as linkedAt',
    ])
    .executeTakeFirstOrThrow();
}

export async function findWorkspaceLink(
  trx: OrgTransaction,
  platform: string,
  externalWorkspaceId: string,
) {
  return trx
    .selectFrom('chat_workspace_links')
    .select([
      'chat_workspace_link_id as chatWorkspaceLinkId',
      'platform',
      'external_workspace_id as externalWorkspaceId',
    ])
    .where('platform', '=', platform as 'slack')
    .where('external_workspace_id', '=', externalWorkspaceId)
    .executeTakeFirst();
}

/** Creates or refreshes a chat user's link (BR4.6). */
export async function upsertChatIdentityLink(
  trx: OrgTransaction,
  l: { chatWorkspaceLinkId: string; externalUserId: string; email: string; now: Date },
) {
  await trx
    .insertInto('chat_identity_links')
    .values({
      organisation_id: currentOrganisation(),
      chat_workspace_link_id: l.chatWorkspaceLinkId,
      external_user_id: l.externalUserId,
      email: l.email.toLowerCase(),
      refreshed_at: l.now,
    })
    .onConflict((oc) =>
      oc.columns(['chat_workspace_link_id', 'external_user_id']).doUpdateSet({
        email: l.email.toLowerCase(),
        refreshed_at: l.now,
      }),
    )
    .execute();
}

/** The chat user's link in this organisation (its workspace is the one linked here). */
export async function findChatIdentityLink(
  trx: OrgTransaction,
  platform: string,
  externalUserId: string,
  externalWorkspaceId?: string,
) {
  let q = trx
    .selectFrom('chat_identity_links as c')
    .innerJoin('chat_workspace_links as w', 'w.chat_workspace_link_id', 'c.chat_workspace_link_id')
    .select([
      'c.chat_identity_link_id as chatIdentityLinkId',
      'c.email',
      'c.refreshed_at as refreshedAt',
      'w.external_workspace_id as externalWorkspaceId',
    ])
    .where('w.platform', '=', platform as 'slack')
    .where('c.external_user_id', '=', externalUserId);
  if (externalWorkspaceId) q = q.where('w.external_workspace_id', '=', externalWorkspaceId);
  return q.executeTakeFirst();
}

export async function chatIdentitiesForEmail(trx: OrgTransaction, email: string) {
  return trx
    .selectFrom('chat_identity_links as c')
    .innerJoin('chat_workspace_links as w', 'w.chat_workspace_link_id', 'c.chat_workspace_link_id')
    .select([
      'w.platform',
      'w.external_workspace_id as externalWorkspaceId',
      'c.external_user_id as externalUserId',
      'c.refreshed_at as refreshedAt',
    ])
    .where('c.email', '=', email.toLowerCase())
    .execute();
}

/** Erasure (BR3.7): links are lookups, not history, so they are deleted. Returns how many. */
export async function deleteChatIdentityLinks(trx: OrgTransaction, email: string) {
  const result = await trx
    .deleteFrom('chat_identity_links')
    .where('email', '=', email.toLowerCase())
    .executeTakeFirst();
  return Number(result.numDeletedRows);
}
