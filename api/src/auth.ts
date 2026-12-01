/**
 * Better Auth as the api serves it: every organisation's address is an allowed host, cookies are
 * Secure, HttpOnly, SameSite=Lax with no Domain (one organisation's address only), and the trusted
 * origins are the organisations' own addresses (security design, Cross-site writes).
 *
 * U2 (security design, Sign-in): accounts are created only from a pending invitation of the
 * request's organisation (BR1.3), a session starts only for an active account of that
 * organisation (BR1.2, BR1.6), email is verified before the first sign-in (BR1.4), and
 * verification and reset emails go through the `email.send` job with ids only (NFR10.2).
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { createAuth, type Auth } from '@ce/db/auth';
import { oAuthProxy } from 'better-auth/plugins';
import type pg from 'pg';
import { expectedOrigin } from './access/origin.ts';
import type { OAuthClient } from './config.ts';
import type { Db } from './db/pool.ts';
import { withOrganisation } from './db/with-organisation.ts';
import type { JobQueue } from './jobs/job-queue.ts';
import { listOrganisationAddresses } from './repo/organisations.ts';
import { currentOrganisation } from './repo/current-organisation.ts';

/** The organisation of the request Better Auth is handling, set by the api's auth route. */
export const authRequest = new AsyncLocalStorage<{ organisationId: string }>();

export interface ApiAuthSettings {
  pool: pg.Pool;
  db: Db;
  secret: string;
  baseDomain: string;
  publicPort: number;
  queue?: Pick<JobQueue, 'enqueue'>;
  google?: OAuthClient;
  microsoft?: OAuthClient;
  /**
   * Hosted mode (infrastructure specification, Q1): the bare service address that Google and
   * Microsoft return to; the OAuth proxy plugin hands the result to the organisation's address.
   */
  oauthProxyURL?: string;
}

export function createApiAuth(s: ApiAuthSettings): Auth {
  const allowedHosts = [`*.${s.baseDomain}`];
  if (s.publicPort !== 443) allowedHosts.push(`*.${s.baseDomain}:${s.publicPort}`);

  const enqueueEmail = async (organisationId: string, kind: string, subjectId: string) => {
    if (!s.queue) return;
    const queue = s.queue;
    await withOrganisation(s.db, organisationId, (trx) =>
      queue.enqueue(trx, 'email.send', { kind, subjectId }),
    );
  };
  const userOrg = async (userId: string) =>
    s.db
      .selectFrom('user')
      .select(['organisation_id', 'status'])
      .where('id', '=', userId)
      .executeTakeFirst();

  return createAuth({
    pool: s.pool,
    secret: s.secret,
    // The fallback serves server-side calls with no request (first-run claim, service accounts).
    baseURL: { allowedHosts, protocol: 'https', fallback: `https://${s.baseDomain}` },
    trustedOrigins: async () => {
      try {
        return (await listOrganisationAddresses(s.db)).map((address) =>
          expectedOrigin({ address, baseDomain: s.baseDomain, publicPort: s.publicPort }),
        );
      } catch (error) {
        // Fail closed: with the database unreachable (or the pool closed at shutdown), no
        // origin is trusted, so Better Auth refuses cross-site writes rather than crashing.
        console.error(
          JSON.stringify({
            level: 'error',
            msg: 'trusted origins lookup failed',
            errCode: (error as { code?: string }).code,
          }),
        );
        return [];
      }
    },
    advanced: {
      useSecureCookies: true,
      defaultCookieAttributes: { secure: true, httpOnly: true, sameSite: 'lax', path: '/' },
    },
    async onUserCreate(user) {
      const ctx = authRequest.getStore();
      if (!ctx) return false;
      const invitation = await withOrganisation(s.db, ctx.organisationId, (trx) =>
        trx
          .selectFrom('invitations')
          .select(['role'])
          .where('email', '=', user.email)
          .where('status', '=', 'pending')
          .where('expires_at', '>', new Date())
          .executeTakeFirst(),
      );
      return invitation ? { organisationId: ctx.organisationId, role: invitation.role } : false;
    },
    async afterUserCreate(user) {
      const ctx = authRequest.getStore();
      if (!ctx) return;
      // Idempotent: a retried sign-in finds the invitation already accepted (NFR10.1).
      await withOrganisation(s.db, ctx.organisationId, (trx) =>
        trx
          .updateTable('invitations')
          .set({ status: 'accepted', accepted_user_id: user.id })
          .where('email', '=', user.email)
          .where('status', '=', 'pending')
          .where('organisation_id', '=', currentOrganisation())
          .execute(),
      );
    },
    async onSessionCreate(session) {
      const ctx = authRequest.getStore();
      if (!ctx) return true;
      const user = await userOrg(session.userId);
      return Boolean(
        user && user.organisation_id === ctx.organisationId && user.status === 'active',
      );
    },
    extra: {
      session: { expiresIn: 7 * 86_400, updateAge: 86_400 },
      emailAndPassword: {
        enabled: true,
        requireEmailVerification: true,
        resetPasswordTokenExpiresIn: 3600,
        sendResetPassword: async ({ user, token }) => {
          const row = await s.db
            .selectFrom('verification')
            .select('id')
            .where('identifier', '=', `reset-password:${token}`)
            .executeTakeFirst();
          const u = await userOrg(user.id);
          if (row && u) await enqueueEmail(u.organisation_id, 'reset', row.id);
        },
      },
      emailVerification: {
        sendOnSignUp: true,
        autoSignInAfterVerification: true,
        sendVerificationEmail: async ({ user }) => {
          const u = await userOrg(user.id);
          if (u) await enqueueEmail(u.organisation_id, 'verification', user.id);
        },
      },
      socialProviders: {
        ...(s.google ? { google: { ...s.google, prompt: 'select_account' as const } } : {}),
        // "common": any work tenant, because only invited emails get past onUserCreate (NFR5.4).
        ...(s.microsoft ? { microsoft: { ...s.microsoft, tenantId: 'common' } } : {}),
      },
      plugins: s.oauthProxyURL ? [oAuthProxy({ productionURL: s.oauthProxyURL })] : [],
    },
  });
}
