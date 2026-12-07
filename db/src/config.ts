/** Raised when required environment variables are missing; names only, never values (NFR5.2). */
export class MissingEnvError extends Error {
  readonly missing: readonly string[];
  constructor(missing: readonly string[]) {
    super(`Missing required environment variables: ${missing.join(', ')}`);
    this.missing = missing;
  }
}

/** Returns the named variables, or throws listing every missing name. */
export function requireEnv<const K extends string>(
  names: readonly K[],
  env: NodeJS.ProcessEnv = process.env,
): Record<K, string> {
  const missing = names.filter((name) => !env[name]);
  if (missing.length > 0) throw new MissingEnvError(missing);
  return Object.fromEntries(names.map((name) => [name, env[name]])) as Record<K, string>;
}

/** Startup check: print the missing names and exit, so a container never runs half-configured. */
export function requireEnvOrExit<const K extends string>(
  names: readonly K[],
  env: NodeJS.ProcessEnv = process.env,
): Record<K, string> {
  try {
    return requireEnv(names, env);
  } catch (error) {
    if (!(error instanceof MissingEnvError)) throw error;
    console.error(error.message);
    process.exit(1);
  }
}

/**
 * Every key a deployed copy needs before U2's images start (infrastructure CI/CD, first deploy):
 * the keys `migrate --check` verifies by name, never printing a value. Sorted.
 */
export function deployMissingKeys(env: NodeJS.ProcessEnv): string[] {
  const hosted = env.INSTALL_MODE === 'hosted';
  const required = [
    'DATABASE_URL_MIGRATE',
    'BETTER_AUTH_SECRET',
    'DATABASE_URL_API',
    'DATABASE_URL_WORKER',
    'DATABASE_URL_SYSTEM',
    'PUBLIC_BASE_DOMAIN',
    'SYSTEM_TOKEN_WORKER',
    // U4: provider-key encryption keys (api and migrate).
    'AI_KEY_ENCRYPTION_KEYS',
    'MAIL_PROVIDER',
    'MAIL_FROM_ADDRESS',
    ...(env.MAIL_PROVIDER === 'resend' ? ['MAIL_PROVIDER_API_KEY'] : []),
    ...(env.MAIL_PROVIDER === 'mailpit' ? ['MAILPIT_URL'] : []),
    ...(hosted ? ['HOSTING_REGION', 'OPERATOR_BASE_ADDRESS', 'BETTER_AUTH_OPERATOR_SECRET'] : []),
    // U8: api and worker's object store; self-hosted reads the key pair from garage-init's file.
    ...(hosted
      ? [
          'OBJECT_STORE_ENDPOINT',
          'OBJECT_STORE_PUBLIC_URL',
          'OBJECT_STORE_ACCESS_KEY',
          'OBJECT_STORE_SECRET_KEY',
        ]
      : []),
  ];
  const invalidMode = env.INSTALL_MODE && !['hosted', 'self-hosted'].includes(env.INSTALL_MODE);
  return [
    ...required.filter((name) => !env[name]),
    ...(invalidMode ? ['INSTALL_MODE'] : []),
  ].sort();
}

/** The migrate step's variables; the seed variables are optional and read by the seed. */
export const MIGRATE_ENV = ['DATABASE_URL_MIGRATE', 'BETTER_AUTH_SECRET'] as const;

export function migrateConfig(env: NodeJS.ProcessEnv = process.env) {
  return requireEnvOrExit(MIGRATE_ENV, env);
}
