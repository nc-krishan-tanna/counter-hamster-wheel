/**
 * Better Auth, configured once for both the api and the seed, so passwords and agent keys are
 * always hashed by the library itself (security design, Authentication and Seeding).
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { apiKey } from '@better-auth/api-key';
import { betterAuth, type BetterAuthOptions } from 'better-auth';
import type pg from 'pg';

/**
 * Sign-up with a fixed organisation and role is allowed while this context is set: the seed, and
 * U2's first-run claim. Organisation, role and status are never taken from a request.
 */
export const seedSignUp = new AsyncLocalStorage<{ organisationId: string; role: string }>();

export interface NewUser {
  email: string;
  [field: string]: unknown;
}

export interface AuthSettings {
  pool: pg.Pool;
  secret: string;
  baseURL?: BetterAuthOptions['baseURL'];
  trustedOrigins?: BetterAuthOptions['trustedOrigins'];
  advanced?: BetterAuthOptions['advanced'];
  /**
   * U2 (BR1.3): outside the seed context, the organisation and role a new account gets, from its
   * pending invitation; false refuses the account.
   */
  onUserCreate?: (user: NewUser) => Promise<{ organisationId: string; role: string } | false>;
  /** U2: after an account is created (marks its invitation accepted). */
  afterUserCreate?: (user: { id: string; email: string }) => Promise<void>;
  /** U2 (BR1.2, BR1.3): false refuses a session (wrong organisation, deactivated). */
  onSessionCreate?: (session: { userId: string }) => Promise<boolean>;
  /** U2: the rest of the organisation instance's options (email, providers, plugins). */
  extra?: Partial<BetterAuthOptions>;
}

export function createAuth(settings: AuthSettings) {
  const extra = settings.extra ?? {};
  return betterAuth({
    database: settings.pool,
    secret: settings.secret,
    // The seed never serves HTTP; the api passes the organisations' hosts.
    baseURL: settings.baseURL ?? 'http://localhost',
    trustedOrigins: settings.trustedOrigins,
    advanced: settings.advanced,
    telemetry: { enabled: false },
    ...extra,
    emailAndPassword: { enabled: true, ...extra.emailAndPassword },
    user: {
      additionalFields: {
        organisationId: {
          type: 'string',
          fieldName: 'organisation_id',
          input: false,
          required: false,
        },
        role: { type: 'string', input: false, required: false, defaultValue: 'Contributor' },
        status: { type: 'string', input: false, required: false, defaultValue: 'active' },
      },
    },
    databaseHooks: {
      user: {
        create: {
          before: async (user) => {
            const email = String(user.email).toLowerCase();
            const seed = seedSignUp.getStore();
            if (seed) return { data: { ...user, email, ...seed } };
            const placed = settings.onUserCreate
              ? await settings.onUserCreate({ ...user, email })
              : false;
            if (!placed) return false;
            return { data: { ...user, email, ...placed } };
          },
          after: async (user) => {
            if (!seedSignUp.getStore() && settings.afterUserCreate)
              await settings.afterUserCreate({ id: user.id, email: user.email });
          },
        },
      },
      session: {
        create: {
          before: async (session) => {
            if (seedSignUp.getStore() || !settings.onSessionCreate) return;
            return (await settings.onSessionCreate({ userId: session.userId })) ? undefined : false;
          },
        },
      },
    },
    // Rate limits on the public API come with U20; U2's own limiter covers sign-in.
    rateLimit: { enabled: false },
    plugins: [apiKey({ rateLimit: { enabled: false } }), ...(extra.plugins ?? [])],
  });
}

export type Auth = ReturnType<typeof createAuth>;
