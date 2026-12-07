import { objectStoreSettings } from '@ce/api/config';
import { MissingEnvError, requireEnvOrExit } from '@ce/db/config';
import { EXTRACT_BINARY } from './ingestion/upload-handler.ts';

export const WORKER_ENV = ['DATABASE_URL_WORKER'] as const;

export function workerConfig(env: NodeJS.ProcessEnv = process.env) {
  const vars = requireEnvOrExit(WORKER_ENV, env);
  return { databaseUrl: vars.DATABASE_URL_WORKER, port: Number(env.PORT || 3001) };
}

/** U8: concurrency defaults (infrastructure design; upload 1 so one extraction fits in 1 GB). */
const INGESTION_DEFAULTS = {
  INGESTION_SYNC_CONCURRENCY: 4,
  INGESTION_UPLOAD_CONCURRENCY: 1,
  INGESTION_LISTENER_SLOTS: 4,
  INGESTION_PAGE_SIZE: 100,
} as const;

/** U8's worker settings; a missing or invalid one throws `MissingEnvError` naming it. */
export function ingestionConfig(env: NodeJS.ProcessEnv = process.env) {
  const objectStore = objectStoreSettings(env, { publicUrl: false });
  const bad: string[] = [];
  const count = (name: keyof typeof INGESTION_DEFAULTS) => {
    const raw = env[name];
    if (!raw) return INGESTION_DEFAULTS[name];
    if (!/^[1-9]\d{0,3}$/.test(raw)) bad.push(name);
    return Number(raw);
  };
  const config = {
    objectStore,
    syncConcurrency: count('INGESTION_SYNC_CONCURRENCY'),
    uploadConcurrency: count('INGESTION_UPLOAD_CONCURRENCY'),
    listenerSlots: count('INGESTION_LISTENER_SLOTS'),
    pageSize: count('INGESTION_PAGE_SIZE'),
    extractBinary: EXTRACT_BINARY,
  };
  if (bad.length > 0) throw new MissingEnvError(bad);
  return config;
}

export interface MailConfig {
  provider: 'resend' | 'mailpit';
  from: string;
  apiKey?: string;
  mailpitUrl?: string;
  /** The api's internal address, where `email.send` reads each address at send time. */
  apiUrl: string;
  systemToken: string;
}

/** U2's email settings: required keys depend on the provider; names only on failure (NFR5.2). */
export function mailConfig(env: NodeJS.ProcessEnv = process.env): MailConfig {
  const provider = env.MAIL_PROVIDER;
  const missing: string[] = [];
  if (provider !== 'resend' && provider !== 'mailpit') missing.push('MAIL_PROVIDER');
  const required = [
    'MAIL_FROM_ADDRESS',
    'SYSTEM_TOKEN_WORKER',
    ...(provider === 'resend' ? ['MAIL_PROVIDER_API_KEY'] : []),
    ...(provider === 'mailpit' ? ['MAILPIT_URL'] : []),
  ];
  missing.push(...required.filter((name) => !env[name]));
  if (missing.length > 0) throw new MissingEnvError(missing);
  return {
    provider: provider as MailConfig['provider'],
    from: env.MAIL_FROM_ADDRESS ?? '',
    ...(env.MAIL_PROVIDER_API_KEY ? { apiKey: env.MAIL_PROVIDER_API_KEY } : {}),
    ...(env.MAILPIT_URL ? { mailpitUrl: env.MAILPIT_URL } : {}),
    apiUrl: env.API_INTERNAL_URL || 'http://api:3000',
    systemToken: env.SYSTEM_TOKEN_WORKER ?? '',
  };
}
