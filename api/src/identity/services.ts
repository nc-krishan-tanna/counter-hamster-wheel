/**
 * IdentityAccess services (functional spec W1 to W8; rules BR1 to BR4). Every change runs in one
 * `withOrganisation` transaction together with its Admin activity entry (BR5.6, NFR9.2) and,
 * where there is one, its job (BR3.5, NFR10.1).
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { defaultKeyHasher } from '@better-auth/api-key';
import { sql } from 'kysely';
import type { OwnerRef, Role } from '@ce/db/schema';
import type { Principal } from '../access/principal.ts';
import { hitLimit, LIMITS, peekLimit } from '../access/rate-limits.ts';
import { authRequest } from '../auth.ts';
import { withOrganisation, type OrgTransaction } from '../db/with-organisation.ts';
import type { ServiceDeps } from '../deps.ts';
import { DETAILS, ProblemError, problemBody } from '../domain/errors.ts';
import { activityAbout, insertActivity, readPersonalDataSetting } from '../settings/index.ts';
import { emailInUseElsewhere, workspaceLinkedElsewhere } from '../tenancy/index.ts';
import * as repo from './repo.ts';
import { canOwn as canOwnIn, effectiveRole, isRole, requireAction } from './roles.ts';

const INVITATION_DAYS = 7;
const CHAT_REFRESH_MS = 24 * 3_600_000;
const MIN_REFUSAL_MS = 300;

const inOrg = <T>(
  d: ServiceDeps,
  p: Pick<Principal, 'organisationId'>,
  fn: (trx: OrgTransaction) => Promise<T>,
) => withOrganisation(d.db, p.organisationId, fn);
const admin = (p: Principal) => requireAction(p, 'admin');
const invalid = (field: string, message: string) =>
  new ProblemError('validation-failed', [{ field, message }]);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// ---------- principals (W3 steps 3 and 5) ----------

/** The caller with its effective role, read on every request (BR2.2, BR3.3). */
export async function loadPrincipal(
  db: ServiceDeps['db'],
  who: { kind: 'user' | 'service-account'; id: string; organisationId: string },
): Promise<Principal> {
  return withOrganisation(db, who.organisationId, async (trx) => {
    if (who.kind === 'service-account') {
      const a = await repo.getServiceAccount(trx, who.id);
      if (!a || a.status !== 'active') throw new ProblemError('unauthenticated');
      return {
        kind: 'service-account',
        id: who.id,
        role: a.role,
        organisationId: who.organisationId,
        purpose: a.purpose,
      };
    }
    const r = await repo.principalRecord(trx, who.id);
    if (!r || r.status !== 'active') throw new ProblemError('unauthenticated');
    return {
      kind: 'user',
      id: who.id,
      role: effectiveRole(r.role, r.groupRoles),
      organisationId: who.organisationId,
    };
  });
}

/** C7 `Access.approvers` (BR2.6). */
export const approvers = (d: ServiceDeps, organisationId: string) =>
  withOrganisation(d.db, organisationId, (trx) => repo.approverIds(trx));

/** C7 additive `canOwn` (BR2.4). */
export const canOwn = (trx: OrgTransaction, owner: OwnerRef) => canOwnIn(trx, owner);

// ---------- people (W4, W5) ----------

export async function listPeople(
  d: ServiceDeps,
  actor: Principal,
  o: { limit: number; cursor?: string },
) {
  admin(actor);
  const rows = await inOrg(d, actor, (trx) =>
    repo.listUsers(trx, { limit: o.limit + 1, after: o.cursor }),
  );
  const users = rows.slice(0, o.limit);
  return { users, nextCursor: rows.length > o.limit ? (users.at(-1)?.userId ?? null) : null };
}

async function personHere(trx: OrgTransaction, userId: string) {
  const user = await repo.getUser(trx, userId);
  if (!user) throw new ProblemError('not-found');
  return user;
}

async function keepAnAdmin(trx: OrgTransaction, userId: string) {
  if ((await repo.countActiveOwnAdmins(trx, userId)) === 0)
    throw new ProblemError('conflict', [], DETAILS.lastAdmin);
}

/** BR3.2: only an Admin; never the last active own-role Admin. Applies from the next request. */
export async function changeRole(d: ServiceDeps, actor: Principal, userId: string, role: string) {
  admin(actor);
  if (!isRole(role)) throw invalid('role', 'Not a role.');
  return inOrg(d, actor, async (trx) => {
    const user = await personHere(trx, userId);
    if (user.role === role) return;
    if (user.role === 'Admin' && user.status === 'active') await keepAnAdmin(trx, userId);
    await repo.updateUser(trx, userId, { role });
    await insertActivity(trx, {
      actorId: actor.id,
      action: 'role-change',
      subjectRef: `user:${userId}`,
      changedFields: { role: { from: user.role, to: role } },
    });
  });
}

/** W5: deactivate (sessions end, `user.deactivated` in the same transaction) or reactivate. */
export async function setPersonStatus(
  d: ServiceDeps,
  actor: Principal,
  userId: string,
  status: 'active' | 'deactivated',
) {
  admin(actor);
  return inOrg(d, actor, async (trx) => {
    const user = await personHere(trx, userId);
    if (user.status === status) return;
    if (user.erasedAt) throw new ProblemError('conflict');
    if (status === 'deactivated') {
      if (user.role === 'Admin') await keepAnAdmin(trx, userId);
      const at = d.now();
      await repo.updateUser(trx, userId, { status, deactivated_at: at });
      await repo.deleteSessions(trx, userId);
      await insertActivity(trx, {
        actorId: actor.id,
        action: 'deactivate',
        subjectRef: `user:${userId}`,
      });
      await d.queue.enqueue(trx, 'user.deactivated', { userId, deactivatedAt: at.toISOString() });
    } else {
      await repo.updateUser(trx, userId, { status, deactivated_at: null });
      await insertActivity(trx, {
        actorId: actor.id,
        action: 'reactivate',
        subjectRef: `user:${userId}`,
      });
    }
  });
}

// ---------- invitations (W1) ----------

/** Holds a refusal until `MIN_REFUSAL_MS` after `started` (review R-01). */
export async function padRefusal(started: number) {
  const wait = MIN_REFUSAL_MS - (performance.now() - started);
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
}

export async function invite(
  d: ServiceDeps,
  actor: Principal,
  input: { email: string; role: string },
) {
  const started = performance.now();
  try {
    admin(actor);
    const email = input.email.trim().toLowerCase();
    if (!EMAIL.test(email) || email.length > 320) throw invalid('email', 'Not an email address.');
    if (!isRole(input.role)) throw invalid('role', 'Not a role.');
    const limit = await hitLimit(d.db, LIMITS.invitation, actor.organisationId, d.now());
    if (!limit.allowed)
      throw Object.assign(new ProblemError('rate-limited'), {
        retryAfter: limit.retryAfterSeconds,
      });
    // BR1.6: an account or a pending invitation anywhere else, checked under the system role.
    if (await emailInUseElsewhere(d, email, actor.organisationId))
      throw new ProblemError('conflict', [], DETAILS.emailCantBeInvited);
    return await inOrg(d, actor, async (trx) => {
      if (await repo.userByEmail(trx, email))
        throw new ProblemError('conflict', [], DETAILS.alreadyAMember);
      await repo.cancelPendingInvitation(trx, email);
      const now = d.now();
      const inv = await repo.insertInvitation(trx, {
        email,
        role: input.role as Role,
        invitedBy: actor.id,
        expiresAt: new Date(now.getTime() + INVITATION_DAYS * 86_400_000),
      });
      await insertActivity(trx, {
        actorId: actor.id,
        action: 'invite',
        subjectRef: `invitation:${inv.invitationId}`,
        changedFields: { role: input.role },
      });
      await d.queue.enqueue(trx, 'email.send', { kind: 'invitation', subjectId: inv.invitationId });
      return inv;
    });
  } catch (error) {
    await padRefusal(started);
    throw error;
  }
}

async function pendingHere(trx: OrgTransaction, invitationId: string) {
  const inv = /^[0-9a-f-]{36}$/i.test(invitationId)
    ? await repo.findInvitation(trx, invitationId)
    : undefined;
  if (!inv) throw new ProblemError('not-found');
  if (inv.status !== 'pending') throw new ProblemError('conflict');
  return inv;
}

export async function resendInvitation(d: ServiceDeps, actor: Principal, invitationId: string) {
  admin(actor);
  return inOrg(d, actor, async (trx) => {
    await pendingHere(trx, invitationId);
    const updated = await repo.updateInvitation(trx, invitationId, {
      expiresAt: new Date(d.now().getTime() + INVITATION_DAYS * 86_400_000),
    });
    await insertActivity(trx, {
      actorId: actor.id,
      action: 'invite',
      subjectRef: `invitation:${invitationId}`,
    });
    await d.queue.enqueue(trx, 'email.send', { kind: 'invitation', subjectId: invitationId });
    if (!updated) throw new ProblemError('not-found');
    return updated;
  });
}

export async function cancelInvitation(d: ServiceDeps, actor: Principal, invitationId: string) {
  admin(actor);
  await inOrg(d, actor, async (trx) => {
    await pendingHere(trx, invitationId);
    await repo.updateInvitation(trx, invitationId, { status: 'cancelled' });
    await insertActivity(trx, {
      actorId: actor.id,
      action: 'invite-cancel',
      subjectRef: `invitation:${invitationId}`,
    });
  });
}

/** BR1.3: the pending, unexpired invitation an account would be created from, if any. */
export async function invitationForSignUp(d: ServiceDeps, organisationId: string, email: string) {
  return withOrganisation(d.db, organisationId, (trx) =>
    repo.pendingInvitationFor(trx, email, d.now()),
  );
}

// ---------- password sign-in (W2; NFR5.2, NFR5.5) ----------

const refusal = (code: 'unauthenticated' | 'rate-limited', retryAfter?: number) => {
  const error = new ProblemError(
    code,
    [],
    code === 'unauthenticated' ? DETAILS.signInRefused : undefined,
  );
  return new Response(JSON.stringify(problemBody(error)), {
    status: error.status,
    headers: {
      'content-type': 'application/problem+json',
      ...(retryAfter ? { 'retry-after': String(retryAfter) } : {}),
    },
  });
};

/**
 * Password sign-in through Better Auth with our limits: 30 attempts per client address and 5 wrong
 * passwords per email as typed (known or not) in 15 minutes. Every refusal is the same body,
 * held to at least 300 ms. Better Auth itself refuses another organisation's account (session hook).
 */
export async function signInWithPassword(
  d: ServiceDeps,
  input: { organisationId: string; email: string; password: string; ip: string; headers: Headers },
): Promise<Response> {
  const started = performance.now();
  const email = input.email.trim().toLowerCase();
  const now = d.now();
  const refuse = async (res: Response) => {
    await padRefusal(started);
    return res;
  };
  const ip = await hitLimit(d.db, LIMITS.passwordIp, input.ip, now);
  if (!ip.allowed) return refuse(refusal('rate-limited', ip.retryAfterSeconds));
  const locked = await peekLimit(d.db, LIMITS.passwordAccount, email, now);
  if (!locked.allowed) return refuse(refusal('rate-limited', locked.retryAfterSeconds));
  let res: Response;
  try {
    res = await authRequest.run({ organisationId: input.organisationId }, () =>
      d.auth.api.signInEmail({
        body: { email, password: input.password },
        headers: input.headers,
        asResponse: true,
      }),
    );
  } catch {
    res = new Response(null, { status: 401 });
  }
  if (res.ok) return res;
  await hitLimit(d.db, LIMITS.passwordAccount, email, now);
  return refuse(refusal('unauthenticated'));
}

// ---------- groups (W4) ----------

async function activeMembersHere(trx: OrgTransaction, userIds: string[]) {
  for (const [i, id] of userIds.entries()) {
    const u = await repo.getUser(trx, id);
    if (!u || u.status !== 'active')
      throw invalid(`memberUserIds[${i}]`, 'Not an active person of this organisation.');
  }
}

export async function listGroups(d: ServiceDeps, actor: Principal) {
  return inOrg(d, actor, (trx) => repo.listGroups(trx));
}

export async function createGroup(
  d: ServiceDeps,
  actor: Principal,
  input: { name: string; role: string; memberUserIds: string[] },
) {
  admin(actor);
  if (!isRole(input.role)) throw invalid('role', 'Not a role.');
  if (input.memberUserIds.length === 0)
    throw invalid('memberUserIds', 'A group needs at least one member.');
  return inOrg(d, actor, async (trx) => {
    await activeMembersHere(trx, input.memberUserIds);
    const g = await repo.insertGroup(trx, { name: input.name, role: input.role as Role });
    await repo.addGroupMembers(trx, g.groupId, input.memberUserIds);
    await insertActivity(trx, {
      actorId: actor.id,
      action: 'group-change',
      subjectRef: `group:${g.groupId}`,
      changedFields: { created: true, role: input.role },
    });
    return (await repo.getGroup(trx, g.groupId)) as repo.GroupRow;
  });
}

const isUuid = (v: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

async function groupHere(trx: OrgTransaction, groupId: string) {
  const g = isUuid(groupId) ? await repo.getGroup(trx, groupId) : undefined;
  if (!g) throw new ProblemError('not-found');
  return g;
}

export async function changeGroup(
  d: ServiceDeps,
  actor: Principal,
  groupId: string,
  input: {
    name?: string;
    role?: string;
    addMemberUserIds?: string[];
    removeMemberUserIds?: string[];
  },
) {
  admin(actor);
  if (input.role !== undefined && !isRole(input.role)) throw invalid('role', 'Not a role.');
  return inOrg(d, actor, async (trx) => {
    const before = await groupHere(trx, groupId);
    const add = input.addMemberUserIds ?? [];
    const remove = input.removeMemberUserIds ?? [];
    await activeMembersHere(trx, add);
    const after = new Set([...before.memberUserIds, ...add]);
    for (const id of remove) after.delete(id);
    if (after.size === 0) throw new ProblemError('conflict', [], DETAILS.groupNotEmpty);
    await repo.updateGroup(trx, groupId, {
      name: input.name,
      role: input.role as Role | undefined,
    });
    await repo.addGroupMembers(trx, groupId, add);
    await repo.removeGroupMembers(trx, groupId, remove);
    await insertActivity(trx, {
      actorId: actor.id,
      action: 'group-change',
      subjectRef: `group:${groupId}`,
      changedFields: {
        ...(input.role && input.role !== before.role
          ? { role: { from: before.role, to: input.role } }
          : {}),
        ...(input.name ? { renamed: true } : {}),
        ...(add.length ? { addedMemberUserIds: add } : {}),
        ...(remove.length ? { removedMemberUserIds: remove } : {}),
      },
    });
    return (await repo.getGroup(trx, groupId)) as repo.GroupRow;
  });
}

/** True when a current item names the group as an owner (BR2.7; reads U3's current versions). */
async function groupOwnsCurrentItem(trx: OrgTransaction, groupId: string) {
  const { rows } = await sql<{ one: number }>`
    SELECT 1 AS one FROM items i JOIN item_versions v ON v.version_id = i.current_version_id
     WHERE v.owners @> ${JSON.stringify([{ kind: 'group', ref_id: groupId }])}::jsonb LIMIT 1
  `.execute(trx);
  return rows.length > 0;
}

export async function removeGroup(d: ServiceDeps, actor: Principal, groupId: string) {
  admin(actor);
  await inOrg(d, actor, async (trx) => {
    await groupHere(trx, groupId);
    if (await groupOwnsCurrentItem(trx, groupId))
      throw new ProblemError('conflict', [], DETAILS.groupOwnsItems);
    await repo.deleteGroup(trx, groupId);
    await insertActivity(trx, {
      actorId: actor.id,
      action: 'group-change',
      subjectRef: `group:${groupId}`,
      changedFields: { deleted: true },
    });
  });
}

// ---------- personal data (W6) ----------

async function personalDataAllowed(trx: OrgTransaction, actor: Principal) {
  admin(actor);
  if (!(await readPersonalDataSetting(trx))) throw new ProblemError('forbidden');
}

export async function exportPerson(d: ServiceDeps, actor: Principal, userId: string) {
  admin(actor);
  return inOrg(d, actor, async (trx) => {
    await personalDataAllowed(trx, actor);
    const account = await personHere(trx, userId);
    const groupIds = await repo.groupIdsOf(trx, userId);
    const invitations = account.erasedAt ? [] : await repo.invitationsForEmail(trx, account.email);
    const chatIdentities = account.erasedAt
      ? []
      : await repo.chatIdentitiesForEmail(trx, account.email);
    const adminActivity = await activityAbout(trx, [
      `user:${userId}`,
      ...invitations.map((i) => `invitation:${i.invitationId}`),
    ]);
    const named = await sql<{ kind: string; id: string }>`
      SELECT 'proposal' AS kind, proposal_id::text AS id FROM proposals WHERE proposer_id = ${userId}
      UNION ALL SELECT 'decision', decision_id::text FROM decisions WHERE decider_id = ${userId}
      UNION ALL SELECT 'item', item_id::text FROM item_versions
                 WHERE approved_by = ${userId} OR owners @> ${JSON.stringify([{ kind: 'user', ref_id: userId }])}::jsonb
    `.execute(trx);
    await insertActivity(trx, {
      actorId: actor.id,
      action: 'personal-data-export',
      subjectRef: `user:${userId}`,
    });
    const ids = (kind: string) => [
      ...new Set(named.rows.filter((r) => r.kind === kind).map((r) => r.id)),
    ];
    return {
      account,
      groupIds,
      invitations,
      chatIdentities,
      adminActivity,
      itemIds: ids('item'),
      proposalIds: ids('proposal'),
      decisionIds: ids('decision'),
    };
  });
}

/** BR3.7, NFR6.2: one transaction clears every place U2 holds the name or email. */
export async function erasePerson(d: ServiceDeps, actor: Principal, userId: string) {
  admin(actor);
  await inOrg(d, actor, async (trx) => {
    await personalDataAllowed(trx, actor);
    const user = await personHere(trx, userId);
    if (user.status !== 'deactivated') throw new ProblemError('conflict', [], DETAILS.stillActive);
    if (user.erasedAt) return;
    await repo.clearInvitationEmails(trx, user.email);
    await repo.deleteChatIdentityLinks(trx, user.email);
    await repo.deleteSessions(trx, userId);
    await repo.deleteAccounts(trx, userId);
    // Better Auth requires an email: a placeholder carrying no personal data.
    await repo.updateUser(trx, userId, {
      name: 'former member',
      email: `erased-${userId}@invalid`,
      erased_at: d.now(),
    });
    await trx.deleteFrom('verification').where('identifier', '=', user.email).execute();
    await insertActivity(trx, {
      actorId: actor.id,
      action: 'personal-data-erase',
      subjectRef: `user:${userId}`,
    });
  });
}

// ---------- service accounts (W7) ----------

export async function createServiceAccount(
  d: ServiceDeps,
  actor: Principal,
  input: { name: string; role: string },
) {
  admin(actor);
  if (input.role !== 'Reader' && input.role !== 'Contributor')
    throw invalid('role', 'A service account is a Reader or a Contributor.');
  const token = `ce_${randomBytes(32).toString('base64url')}`;
  const serviceAccountId = randomUUID();
  const apiKeyId = randomUUID();
  await inOrg(d, actor, async (trx) => {
    const now = d.now();
    await trx
      .insertInto('apikey')
      .values({
        id: apiKeyId,
        configId: 'default',
        name: input.name,
        start: null,
        referenceId: serviceAccountId,
        prefix: null,
        key: await defaultKeyHasher(token),
        enabled: true,
        rateLimitEnabled: false,
        requestCount: 0,
        createdAt: now,
        updatedAt: now,
      })
      .execute();
    await repo.insertServiceAccount(trx, {
      serviceAccountId,
      name: input.name,
      role: input.role as 'Reader' | 'Contributor',
      apiKeyId,
      createdBy: actor.id,
    });
    await insertActivity(trx, {
      actorId: actor.id,
      action: 'service-account-create',
      subjectRef: `service-account:${serviceAccountId}`,
      changedFields: { role: input.role },
    });
  });
  // BR4.2: the only time the token is returned; only its hash is stored.
  return { serviceAccountId, name: input.name, role: input.role, token };
}

/** U15 BR4.1: Settings → AI agents (Admin only). */
export async function listServiceAccounts(d: ServiceDeps, actor: Principal) {
  admin(actor);
  return { serviceAccounts: await inOrg(d, actor, (trx) => repo.listAgentAccounts(trx)) };
}

export async function revokeServiceAccount(
  d: ServiceDeps,
  actor: Principal,
  serviceAccountId: string,
) {
  admin(actor);
  await inOrg(d, actor, async (trx) => {
    const account = isUuid(serviceAccountId)
      ? await repo.getServiceAccount(trx, serviceAccountId)
      : undefined;
    if (!account || account.purpose !== 'agent') throw new ProblemError('not-found');
    await repo.setServiceAccountStatus(trx, serviceAccountId, 'deactivated');
    await trx
      .updateTable('apikey')
      .set({ enabled: false })
      .where('id', '=', account.apiKeyId)
      .execute();
    await insertActivity(trx, {
      actorId: actor.id,
      action: 'service-account-revoke',
      subjectRef: `service-account:${serviceAccountId}`,
    });
  });
}

// ---------- chat (W8) ----------

export async function linkWorkspace(
  d: ServiceDeps,
  actor: Principal,
  input: { platform: 'slack' | 'teams'; externalWorkspaceId: string },
) {
  admin(actor);
  if (
    await workspaceLinkedElsewhere(
      d,
      input.platform,
      input.externalWorkspaceId,
      actor.organisationId,
    )
  )
    throw new ProblemError('conflict', [], DETAILS.workspaceLinked);
  return inOrg(d, actor, async (trx) => {
    const existing = await repo.findWorkspaceLink(trx, input.platform, input.externalWorkspaceId);
    if (existing) return existing;
    const link = await repo.insertWorkspaceLink(trx, { ...input, linkedBy: actor.id });
    await insertActivity(trx, {
      actorId: actor.id,
      action: 'workspace-link',
      subjectRef: `chat-workspace:${link.chatWorkspaceLinkId}`,
    });
    return link;
  });
}

/**
 * C7 additive `recordChatIdentity` (BR4.6): creates or refreshes the chat user's email in the
 * current organisation; without an email it only reports whether the link needs refreshing.
 */
export async function recordChatIdentity(
  d: ServiceDeps,
  organisationId: string,
  input: { platform: string; externalWorkspaceId: string; externalUserId: string; email?: string },
): Promise<{ needsRefresh: boolean }> {
  return withOrganisation(d.db, organisationId, async (trx) => {
    const ws = await repo.findWorkspaceLink(trx, input.platform, input.externalWorkspaceId);
    if (!ws) throw new ProblemError('not-found');
    const now = d.now();
    if (input.email) {
      await repo.upsertChatIdentityLink(trx, {
        chatWorkspaceLinkId: ws.chatWorkspaceLinkId,
        externalUserId: input.externalUserId,
        email: input.email,
        now,
      });
      return { needsRefresh: false };
    }
    const link = await repo.findChatIdentityLink(
      trx,
      input.platform,
      input.externalUserId,
      input.externalWorkspaceId,
    );
    return { needsRefresh: !link || now.getTime() - link.refreshedAt.getTime() > CHAT_REFRESH_MS };
  });
}

/** C7 `Access.resolveChatIdentity` (BR4.3, BR4.4): matched at each request; null when none. */
export async function resolveChatIdentity(
  d: ServiceDeps,
  organisationId: string,
  input: { platform: string; externalWorkspaceId?: string; externalUserId: string },
): Promise<string | null> {
  return withOrganisation(d.db, organisationId, async (trx) => {
    const link = await repo.findChatIdentityLink(
      trx,
      input.platform,
      input.externalUserId,
      input.externalWorkspaceId,
    );
    if (!link) return null;
    const user = await repo.userByEmail(trx, link.email);
    return user && user.status === 'active' ? user.userId : null;
  });
}

export async function getMe(d: ServiceDeps, principal: Principal) {
  if (principal.kind === 'service-account') {
    const a = await inOrg(d, principal, (trx) => repo.getServiceAccount(trx, principal.id));
    return { kind: principal.kind, id: principal.id, name: a?.name ?? '', role: principal.role };
  }
  const u = await inOrg(d, principal, (trx) => repo.getUser(trx, principal.id));
  return {
    kind: principal.kind,
    id: principal.id,
    name: u?.name ?? '',
    email: u?.email ?? '',
    role: principal.role,
  };
}
