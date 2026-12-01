import { MissingEnvError, requireEnvOrExit } from '@ce/db/config';

export const WORKER_ENV = ['DATABASE_URL_WORKER'] as const;

export function workerConfig(env: NodeJS.ProcessEnv = process.env) {
  const vars = requireEnvOrExit(WORKER_ENV, env);
  return { databaseUrl: vars.DATABASE_URL_WORKER, port: Number(env.PORT || 3001) };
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
