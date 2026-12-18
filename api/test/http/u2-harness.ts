/**
 * U2 HTTP fixture: the full app (request pipeline, U2 routes, operator API, internal address) on a
 * database of its own, with acme and globex seeded, a system token per container and an operator
 * with an enrolled authenticator app.
 */
import { createOTP } from '@better-auth/utils/otp';
import pg from 'pg';
import type { InjectOptions, LightMyRequestResponse } from 'fastify';
import { buildApp, type AppDeps } from '../../src/app.ts';
import { createApiMetrics, type ApiMetrics } from '../../src/metrics.ts';
import type { LogoStore } from '../../src/web-admin/services.ts';
import { createOperator, createOperatorAuth } from '../../src/tenancy/index.ts';
import { domainU2, type DomainU2 } from '../domain/u2-setup.ts';

export const SYSTEM_TOKENS = {
  worker: 'worker-token-for-tests-only-0123456789',
  chatbot: 'chatbot-token-for-tests-only-012345678',
};

export interface U2Call {
  method?: InjectOptions['method'];
  url: string;
  host?: string;
  org?: 'acme' | 'globex';
  cookie?: string;
  token?: string;
  body?: unknown;
  headers?: Record<string, string>;
  remoteAddress?: string;
}

export interface U2Api extends DomainU2 {
  app: Awaited<ReturnType<typeof buildApp>>;
  metrics: ApiMetrics;
  logs: string[];
  call(o: U2Call): Promise<LightMyRequestResponse>;
  signIn(org: 'acme' | 'globex', email: string, password: string): Promise<string>;
  ownerCookie(org: 'acme' | 'globex'): Promise<string>;
  operator: { id: string; email: string; password: string; code(): Promise<string> };
  operatorCookie(): Promise<string>;
}

const cookieOf = (res: LightMyRequestResponse) =>
  ([] as string[])
    .concat(res.headers['set-cookie'] ?? [])
    .map((c) => c.split(';')[0])
    .join('; ');

export async function u2Api(
  options: {
    installMode?: 'hosted' | 'self-hosted';
    ai?: AppDeps['ai'];
    /** U16: stand-in platform checks and the keyring for chat apps. */
    chat?: AppDeps['chat'];
    /** U19: where logos are kept (none: the logo routes answer 503). */
    logoStore?: LogoStore;
  } = {},
): Promise<U2Api> {
  const f = await domainU2(options);
  const opPool = new pg.Pool({ connectionString: f.t.url('ce_api'), max: 2 });
  const operatorAuth = createOperatorAuth({
    pool: opPool,
    secret: `${f.s.env.BETTER_AUTH_SECRET}-operators`,
    baseURL: 'https://operator.localhost',
  });
  const metrics = createApiMetrics();
  const logs: string[] = [];
  const app = await buildApp({
    db: f.db,
    auth: f.deps.auth,
    config: { baseDomain: 'localhost', publicPort: 443 },
    metrics,
    logStream: { write: (line: string) => void logs.push(line) },
    u2: {
      services: f.deps,
      operatorAuth,
      operatorAddress: 'operator.localhost',
      systemTokens: SYSTEM_TOKENS,
    },
    ...(options.ai ? { ai: options.ai } : {}),
    ...(options.chat ? { chat: options.chat } : {}),
    webAdmin: {
      jobs: f.jobQueue,
      ...(options.logoStore ? { logoStore: options.logoStore } : {}),
    },
  });
  await app.ready();
  const password = 'operator password for tests 1';
  const created = await createOperator(operatorAuth, {
    email: 'op@ops.example',
    name: 'Olive Operator',
    password,
  });

  const call = (o: U2Call) => {
    const method = o.method ?? 'GET';
    const host = o.host ?? `${o.org ?? 'acme'}.localhost`;
    const headers: Record<string, string> = { host, ...o.headers };
    if (o.cookie) headers.cookie = o.cookie;
    if (o.token) headers.authorization = `Bearer ${o.token}`;
    if (o.cookie && method !== 'GET' && !headers.origin) headers.origin = `https://${host}`;
    return app.inject({
      method,
      url: o.url,
      headers,
      remoteAddress: o.remoteAddress ?? '172.18.0.9',
      ...(o.body !== undefined ? { payload: o.body as object } : {}),
    });
  };
  const signIn = async (org: 'acme' | 'globex', email: string, pw: string) => {
    const res = await call({
      method: 'POST',
      url: '/api/auth/sign-in/email',
      org,
      headers: { origin: `https://${org}.localhost`, 'content-type': 'application/json' },
      body: { email, password: pw },
    });
    if (res.statusCode !== 200) throw new Error(`sign-in failed: ${res.statusCode} ${res.body}`);
    return cookieOf(res);
  };
  const operator = {
    id: created.operatorId,
    email: 'op@ops.example',
    password,
    code: () => createOTP(created.totpSecret).totp(),
  };
  return {
    ...f,
    app,
    metrics,
    logs,
    call,
    signIn,
    ownerCookie: (org) => signIn(org, f.s[org].ownerEmail, f.s[org].ownerPassword),
    operator,
    async operatorCookie() {
      const res = await call({
        method: 'POST',
        url: '/operator/sign-in',
        host: 'operator.localhost',
        body: { email: operator.email, password, code: await operator.code() },
      });
      if (res.statusCode !== 200)
        throw new Error(`operator sign-in failed: ${res.statusCode} ${res.body}`);
      return cookieOf(res);
    },
    async close() {
      await app.close();
      await opPool.end();
      await f.close();
    },
  };
}
