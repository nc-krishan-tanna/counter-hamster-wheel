import { readFileSync } from 'node:fs';
import { parseKeyring, type Keyring } from '@ce/db/ai-key-seal';
import { MissingEnvError, requireEnvOrExit } from '@ce/db/config';

export const API_ENV = ['DATABASE_URL_API', 'BETTER_AUTH_SECRET', 'PUBLIC_BASE_DOMAIN'] as const;

export interface ApiConfig {
  databaseUrl: string;
  authSecret: string;
  baseDomain: string;
  /** Port Caddy publishes HTTPS on; 443 means no port in the address. */
  publicPort: number;
  port: number;
}

export function apiConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const vars = requireEnvOrExit(API_ENV, env);
  return {
    databaseUrl: vars.DATABASE_URL_API,
    authSecret: vars.BETTER_AUTH_SECRET,
    baseDomain: vars.PUBLIC_BASE_DOMAIN,
    publicPort: Number(env.PUBLIC_PORT || 443),
    port: Number(env.PORT || 3000),
  };
}

export type InstallMode = 'self-hosted' | 'hosted';

export interface OAuthClient {
  clientId: string;
  clientSecret: string;
}

/** U2's settings (infrastructure specification, Secrets), read beside `apiConfig`. */
export interface InstallConfig {
  installMode: InstallMode;
  systemDatabaseUrl: string;
  /** System credentials accepted on the internal address (contract C1). */
  systemTokens: { worker: string; chatbot?: string };
  /** U4: provider-key encryption keys (security design, Keys at rest). */
  aiKeys: Keyring;
  hostingRegion?: string;
  operatorAddress?: string;
  operatorSecret?: string;
  google?: OAuthClient;
  microsoft?: OAuthClient;
}

/** Required in every mode, and added in hosted mode (BR6.8, BR6.10, NFR5.7). */
export const INSTALL_ENV = {
  always: ['DATABASE_URL_SYSTEM', 'SYSTEM_TOKEN_WORKER', 'AI_KEY_ENCRYPTION_KEYS'],
  hosted: ['HOSTING_REGION', 'OPERATOR_BASE_ADDRESS', 'BETTER_AUTH_OPERATOR_SECRET'],
} as const;

/** Google and Microsoft are optional, but each is a pair: one half alone is a missing value. */
const OAUTH_PAIRS = [
  ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'],
  ['MICROSOFT_CLIENT_ID', 'MICROSOFT_CLIENT_SECRET'],
] as const;

/** Throws `MissingEnvError` naming every missing (or invalid) key; never a value. */
export function installConfig(env: NodeJS.ProcessEnv = process.env): InstallConfig {
  const mode = env.INSTALL_MODE || 'self-hosted';
  const missing: string[] = [];
  if (mode !== 'self-hosted' && mode !== 'hosted') missing.push('INSTALL_MODE');
  const required = [...INSTALL_ENV.always, ...(mode === 'hosted' ? INSTALL_ENV.hosted : [])];
  missing.push(...required.filter((name) => !env[name]));
  for (const pair of OAUTH_PAIRS) {
    if (pair.some((name) => env[name])) missing.push(...pair.filter((name) => !env[name]));
  }
  // U4 (NFR Design Q1): a malformed value is reported like a missing one, by name only.
  let aiKeys: Keyring | undefined;
  if (env.AI_KEY_ENCRYPTION_KEYS) {
    try {
      aiKeys = parseKeyring(env.AI_KEY_ENCRYPTION_KEYS);
    } catch {
      missing.push('AI_KEY_ENCRYPTION_KEYS');
    }
  }
  if (missing.length > 0 || !aiKeys) throw new MissingEnvError(missing);
  // Every name read below was checked present above.
  const get = (name: string) => env[name] ?? '';
  const pair = (id: string, secret: string) =>
    env[id] ? { clientId: get(id), clientSecret: get(secret) } : undefined;
  return {
    installMode: mode as InstallMode,
    systemDatabaseUrl: get('DATABASE_URL_SYSTEM'),
    systemTokens: {
      worker: get('SYSTEM_TOKEN_WORKER'),
      ...(env.SYSTEM_TOKEN_CHATBOT ? { chatbot: env.SYSTEM_TOKEN_CHATBOT } : {}),
    },
    aiKeys,
    ...(mode === 'hosted'
      ? {
          hostingRegion: env.HOSTING_REGION,
          operatorAddress: env.OPERATOR_BASE_ADDRESS,
          operatorSecret: env.BETTER_AUTH_OPERATOR_SECRET,
        }
      : {}),
    ...(pair('GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET')
      ? { google: pair('GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET') }
      : {}),
    ...(pair('MICROSOFT_CLIENT_ID', 'MICROSOFT_CLIENT_SECRET')
      ? { microsoft: pair('MICROSOFT_CLIENT_ID', 'MICROSOFT_CLIENT_SECRET') }
      : {}),
  };
}

/** U8: where `api` and `worker` reach the object store (infrastructure specification, New settings). */
export interface ObjectStoreSettings {
  endpoint: string;
  publicUrl: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}

/**
 * U8's object-store settings. The key pair comes from `OBJECT_STORE_CREDENTIALS_FILE` when set
 * (self-hosted: written by `garage-init`), else from the two keys. Missing or unreadable settings
 * throw `MissingEnvError` naming them, never a value. Without `publicUrl` (the worker) the public
 * address is the endpoint: the worker never makes a presigned link.
 */
export function objectStoreSettings(
  env: NodeJS.ProcessEnv,
  o: { publicUrl: boolean },
): ObjectStoreSettings {
  const missing: string[] = [];
  const need = (name: string) => {
    if (!env[name]) missing.push(name);
    return env[name] ?? '';
  };
  const endpoint = need('OBJECT_STORE_ENDPOINT');
  const publicUrl = o.publicUrl ? need('OBJECT_STORE_PUBLIC_URL') : endpoint;
  let keys = { accessKeyId: '', secretAccessKey: '' };
  const file = env.OBJECT_STORE_CREDENTIALS_FILE;
  if (file) {
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<typeof keys>;
      if (typeof parsed.accessKeyId !== 'string' || typeof parsed.secretAccessKey !== 'string')
        throw new Error('incomplete');
      keys = { accessKeyId: parsed.accessKeyId, secretAccessKey: parsed.secretAccessKey };
    } catch {
      missing.push('OBJECT_STORE_CREDENTIALS_FILE');
    }
  } else {
    keys = {
      accessKeyId: need('OBJECT_STORE_ACCESS_KEY'),
      secretAccessKey: need('OBJECT_STORE_SECRET_KEY'),
    };
  }
  if (missing.length > 0) throw new MissingEnvError(missing);
  return {
    endpoint,
    publicUrl,
    region: env.OBJECT_STORE_REGION || 'garage',
    bucket: env.OBJECT_STORE_BUCKET || 'context-engine',
    ...keys,
  };
}

/** U8: `api`'s ingestion settings. The test connector kind is registered only with the flag. */
export function apiIngestionConfig(env: NodeJS.ProcessEnv = process.env) {
  return {
    objectStore: objectStoreSettings(env, { publicUrl: true }),
    testConnector: env.INGESTION_TEST_CONNECTOR === 'true',
  };
}

export type ApiIngestionConfig = ReturnType<typeof apiIngestionConfig>;

/** Startup form of `installConfig`: prints the missing names and exits (NFR5.2). */
export function installConfigOrExit(env: NodeJS.ProcessEnv = process.env): InstallConfig {
  try {
    return installConfig(env);
  } catch (error) {
    if (!(error instanceof MissingEnvError)) throw error;
    console.error(error.message);
    process.exit(1);
  }
}
