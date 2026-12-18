/**
 * Tenancy services (W10 to W13; BR6, BR7): hosted sign-up, the self-hosted first-run claim,
 * suspension, support sessions and support reads, and the cross-organisation lookups other
 * modules may ask for (through the `ce_system` pool, which never leaves this module).
 */
import { randomUUID } from 'node:crypto';
import { seedSignUp } from '@ce/db/auth';
import { createOrganisationRows } from '@ce/db/organisations';
import type { Principal } from '../access/principal.ts';
import { hitLimit, LIMITS } from '../access/rate-limits.ts';
import { withOrganisation } from '../db/with-organisation.ts';
import type { ServiceDeps } from '../deps.ts';
import { DETAILS, ProblemError } from '../domain/errors.ts';
import { currentOrganisation } from '../repo/current-organisation.ts';
import * as repo from './repo.ts';
import * as system from './system-db.ts';

const ADDRESS = /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/;
/** BR6.1: never an organisation's address. */
export const RESERVED_ADDRESSES = new Set([
  'www',
  'api',
  'admin',
  'operator',
  'operators',
  'mail',
  'status',
  'app',
  'auth',
  'support',
  'help',
  'docs',
  'signup',
  'login',
  'static',
  'assets',
  'internal',
]);
const SUPPORT_SESSION_MS = 3_600_000;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// ---------- lookups for other modules (NFR14.2) ----------

export const emailInUseElsewhere = (d: ServiceDeps, email: string, organisationId: string | null) =>
  system.emailInUseElsewhere(d.sys, email.toLowerCase(), organisationId);
export const workspaceLinkedElsewhere = (
  d: ServiceDeps,
  platform: string,
  ws: string,
  organisationId: string,
) => system.workspaceLinkedElsewhere(d.sys, platform, ws, organisationId);
/** C7 additive `organisationForChatWorkspace` (system role only). */
export const organisationForChatWorkspace = (d: ServiceDeps, platform: string, ws: string) =>
  system.organisationForChatWorkspace(d.sys, platform, ws);
/** U16 BR5.2: the chatbot's key lookup by organisation address (system role only). */
export const chatLinksForAddress = (d: ServiceDeps, address: string, platform: string) =>
  system.chatLinksForAddress(d.sys, address, platform);
/** C7 additive `activeOrganisations` (system role only), for the scheduler (BR6.7). */
export const activeOrganisations = (d: ServiceDeps) => system.activeOrganisations(d.sys);

// ---------- sign-up (W10) ----------

export function validateAddress(address: string): 'validation-failed' | 'address-reserved' | null {
  if (!ADDRESS.test(address)) return 'validation-failed';
  return RESERVED_ADDRESSES.has(address) ? 'address-reserved' : null;
}

export interface SignUpInput {
  organisationName: string;
  address: string;
  adminName: string;
  adminEmail: string;
}

/** BR6.2: organisation, settings, first Admin and extraction account in one transaction. */
export async function signUp(d: ServiceDeps, input: SignUpInput, ip = 'unknown') {
  if (d.install.installMode !== 'hosted') throw new ProblemError('not-found');
  const limit = await hitLimit(d.db, LIMITS.signup, ip, d.now());
  if (!limit.allowed)
    throw Object.assign(new ProblemError('rate-limited'), { retryAfter: limit.retryAfterSeconds });
  const address = input.address.toLowerCase();
  const bad = validateAddress(address);
  if (bad)
    throw new ProblemError(
      bad,
      bad === 'validation-failed' ? [{ field: 'address', message: 'Not a valid address.' }] : [],
    );
  const email = input.adminEmail.trim().toLowerCase();
  if (!EMAIL.test(email))
    throw new ProblemError('validation-failed', [
      { field: 'adminEmail', message: 'Not an email address.' },
    ]);
  if (await repo.addressTaken(d.db, address)) throw new ProblemError('address-taken');
  if (await emailInUseElsewhere(d, email, null))
    throw new ProblemError('conflict', [], DETAILS.emailCantBeInvited);
  try {
    return await d.db.transaction().execute(async (trx) => {
      const { organisationId } = await createOrganisationRows(trx, {
        name: input.organisationName,
        address,
        hostingRegion: d.install.hostingRegion ?? null,
      });
      const userId = randomUUID();
      // The Admin finishes sign-in through Better Auth after verifying the email (BR1.4).
      await trx
        .insertInto('user')
        .values({
          id: userId,
          name: input.adminName,
          email,
          emailVerified: false,
          organisation_id: organisationId,
          role: 'Admin',
        })
        .execute();
      await d.queue.enqueue(trx, 'email.send', { kind: 'verification', subjectId: userId });
      return { organisationId, address, adminUserId: userId };
    });
  } catch (error) {
    // A concurrent sign-up took the address or email between the checks and the insert.
    if ((error as { code?: string }).code === '23505') throw new ProblemError('address-taken');
    throw error;
  }
}

// ---------- first run (W11) ----------

export async function firstRunOpen(d: ServiceDeps, organisationId: string) {
  const row = await d.db
    .selectFrom('user')
    .select('id')
    .where('organisation_id', '=', organisationId)
    .where('role', '=', 'Admin')
    .executeTakeFirst();
  return !row;
}

/** BR6.9: one transaction locks the organisation; exactly one concurrent claim wins. */
export async function claimFirstRun(
  d: ServiceDeps,
  organisationId: string,
  input: { name: string; email: string; password: string },
) {
  return withOrganisation(d.db, organisationId, async (trx) => {
    await repo.lockOrganisation(trx, organisationId);
    const admin = await trx
      .selectFrom('user')
      .select('id')
      .where('organisation_id', '=', currentOrganisation())
      .where('role', '=', 'Admin')
      .executeTakeFirst();
    if (admin) throw new ProblemError('not-found');
    const created = await seedSignUp.run({ organisationId, role: 'Admin' }, () =>
      d.auth.api.signUpEmail({
        body: { email: input.email.toLowerCase(), password: input.password, name: input.name },
      }),
    );
    await trx
      .updateTable('user')
      .set({ emailVerified: true })
      .where('id', '=', created.user.id)
      .execute();
    await trx
      .updateTable('organisations')
      .set({ setup_completed_at: d.now() })
      .where('organisation_id', '=', organisationId)
      .execute();
    return { userId: created.user.id };
  });
}

// ---------- suspension (W12) ----------

const needReason = (reason: string | undefined) => {
  const r = (reason ?? '').trim();
  if (r.length === 0 || r.length > 500)
    throw new ProblemError('reason-required', [], DETAILS.reasonNeeded);
  return r;
};

/** BR7.2: true when the status changed (and was recorded); false when it already was. */
export async function setSuspension(
  d: ServiceDeps,
  operatorId: string,
  organisationId: string,
  status: 'active' | 'suspended',
  reason: string,
) {
  const why = needReason(reason);
  const org = await repo.findOrganisationById(d.db, organisationId);
  if (!org) throw new ProblemError('not-found');
  return withOrganisation(d.db, organisationId, async (trx) => {
    await repo.lockOrganisation(trx, organisationId);
    const current = await repo.findOrganisationById(trx, organisationId);
    if (!current || current.status === status) return false;
    await repo.setOrganisationStatus(trx, organisationId, status, why);
    await repo.insertStatusChange(trx, {
      operatorId,
      fromStatus: current.status,
      toStatus: status,
      reason: why,
    });
    return true;
  });
}

// ---------- support access (W13) ----------

export async function openSupportSession(
  d: ServiceDeps,
  operatorId: string,
  organisationId: string,
  reason: string,
) {
  const why = needReason(reason);
  if (!(await repo.findOrganisationById(d.db, organisationId))) throw new ProblemError('not-found');
  return withOrganisation(d.db, organisationId, async (trx) => {
    const openedAt = d.now();
    const session = await trx
      .insertInto('support_sessions')
      .values({
        organisation_id: currentOrganisation(),
        operator_id: operatorId,
        reason: why,
        opened_at: openedAt,
        expires_at: new Date(openedAt.getTime() + SUPPORT_SESSION_MS),
      })
      .returning([
        'support_session_id as supportSessionId',
        'opened_at as openedAt',
        'expires_at as expiresAt',
      ])
      .executeTakeFirstOrThrow();
    // BR7.7: every active Admin, in the same transaction.
    const admins = await trx
      .selectFrom('user')
      .select('id')
      .where('organisation_id', '=', currentOrganisation())
      .where('role', '=', 'Admin')
      .where('status', '=', 'active')
      .execute();
    for (const a of admins)
      await d.notify.notify(
        trx,
        a.id,
        'support-session-opened',
        `support-session:${session.supportSessionId}`,
      );
    return { ...session, organisationId };
  });
}

/**
 * BR7.5, NFR14.4: (1) check the operator's support session under ce_system; (2) write the log
 * entry in the organisation and commit; (3) read in a read-only transaction of that organisation.
 */
export async function supportRead<T>(
  d: ServiceDeps,
  operatorId: string,
  supportSessionId: string,
  subjectRef: string,
  read: (principal: Principal) => Promise<T>,
): Promise<T> {
  const organisationId = await system.supportSessionCheck(d.sys, supportSessionId, operatorId);
  if (!organisationId) throw new ProblemError('forbidden');
  await withOrganisation(d.db, organisationId, async (trx) => {
    const session = await repo.getSupportSession(trx, supportSessionId);
    if (!session) throw new ProblemError('forbidden');
    await repo.insertSupportAccess(trx, {
      supportSessionId,
      operatorId,
      subjectRef,
      reason: session.reason,
    });
  });
  return read({ kind: 'user', id: operatorId, role: 'Reader', organisationId, readOnly: true });
}

export const listOrganisations = (
  d: ServiceDeps,
  o: { limit: number; cursor?: string; q?: string },
) => repo.listOrganisationsPage(d.db, { limit: o.limit, after: o.cursor, q: o.q });

export const listSupportLog = (
  d: ServiceDeps,
  actor: Principal,
  o: { limit: number; cursor?: string },
) => withOrganisation(d.db, actor.organisationId, (trx) => repo.listSupportAccess(trx, o));
