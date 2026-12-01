/**
 * The operators' own Better Auth instance (security design, Operators; BR7.8, NFR5.7): its own
 * tables (`operator_*`), its own secret and its own cookie `operator_session`, mounted only at
 * the operator address on the hosted service. Sign-in needs a password and an authenticator-app
 * code; sessions last 8 hours with no refresh. No sign-up: operators are created only by the
 * server command below.
 */
import { betterAuth, type BetterAuthOptions } from 'better-auth';
import { generateRandomString, symmetricEncrypt } from 'better-auth/crypto';
import { twoFactor } from 'better-auth/plugins';
import pg from 'pg';

export const OPERATOR_COOKIE = 'operator_session';
export const OPERATOR_SESSION_SECONDS = 8 * 3600;

export interface OperatorAuthSettings {
  pool: pg.Pool;
  secret: string;
  baseURL?: BetterAuthOptions['baseURL'];
  trustedOrigins?: string[];
  secureCookies?: boolean;
}

export function createOperatorAuth(s: OperatorAuthSettings) {
  return betterAuth({
    appName: 'Context Engine operators',
    database: s.pool,
    secret: s.secret,
    baseURL: s.baseURL ?? 'http://localhost',
    basePath: '/api/operator-auth',
    trustedOrigins: s.trustedOrigins,
    telemetry: { enabled: false },
    // Our own limiter counts wrong passwords and codes (security design, limits table).
    rateLimit: { enabled: false },
    emailAndPassword: { enabled: true, disableSignUp: true },
    user: { modelName: 'operator_user' },
    account: { modelName: 'operator_account' },
    verification: { modelName: 'operator_verification' },
    session: {
      modelName: 'operator_session',
      expiresIn: OPERATOR_SESSION_SECONDS,
      disableSessionRefresh: true,
    },
    advanced: {
      cookiePrefix: 'operator',
      useSecureCookies: s.secureCookies ?? true,
      cookies: { session_token: { name: OPERATOR_COOKIE } },
      defaultCookieAttributes: { secure: true, httpOnly: true, sameSite: 'lax', path: '/' },
    },
    plugins: [
      twoFactor({
        issuer: 'Context Engine operators',
        schema: { twoFactor: { modelName: 'operator_two_factor' } },
      }),
    ],
  });
}

export type OperatorAuth = ReturnType<typeof createOperatorAuth>;

/**
 * Creates an operator with a password and an enrolled authenticator app, and returns the TOTP
 * secret once, for the person to add to their app (`otpauth://` from it). Server command only.
 */
export async function createOperator(
  auth: OperatorAuth,
  input: { email: string; name: string; password: string },
): Promise<{ operatorId: string; totpSecret: string }> {
  const ctx = await auth.$context;
  const user = await ctx.internalAdapter.createUser(
    {
      email: input.email.toLowerCase(),
      name: input.name,
      emailVerified: true,
      twoFactorEnabled: true,
    },
    { method: 'admin' },
  );
  await ctx.internalAdapter.linkAccount({
    userId: user.id,
    providerId: 'credential',
    accountId: user.id,
    password: await ctx.password.hash(input.password),
  });
  const totpSecret = generateRandomString(32);
  await ctx.adapter.create({
    model: 'twoFactor',
    data: {
      userId: user.id,
      secret: await symmetricEncrypt({ key: ctx.secretConfig, data: totpSecret }),
      backupCodes: await symmetricEncrypt({ key: ctx.secretConfig, data: '[]' }),
      verified: true,
    },
  });
  return { operatorId: user.id, totpSecret };
}

if (import.meta.main) {
  // node api/src/tenancy/operator-auth.ts <email> <name>, with OPERATOR_PASSWORD in the environment.
  const [email, name] = process.argv.slice(2);
  const password = process.env.OPERATOR_PASSWORD;
  const url = process.env.DATABASE_URL_API;
  const secret = process.env.BETTER_AUTH_OPERATOR_SECRET;
  if (!email || !name || !password || !url || !secret) {
    console.error(
      'usage: OPERATOR_PASSWORD=... DATABASE_URL_API=... BETTER_AUTH_OPERATOR_SECRET=... node api/src/tenancy/operator-auth.ts <email> <name>',
    );
    process.exit(1);
  }
  const pool = new pg.Pool({ connectionString: url, max: 1 });
  const created = await createOperator(createOperatorAuth({ pool, secret }), {
    email,
    name,
    password,
  });
  console.log(
    `operator ${created.operatorId} created; authenticator secret: ${created.totpSecret}`,
  );
  await pool.end();
}
