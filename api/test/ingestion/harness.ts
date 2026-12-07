/**
 * U8 end-to-end harness below the containers (unit-test instructions, Mocking): the full api
 * (request pipeline, U2 routes, U8 routes and internal routes) listening on a real port, on the U8
 * fixture's database, with the real job queue, U7's real Notify, a real Garage store, the
 * `test-fixture` connector and a generated keyring. The worker's ingestion code talks to it over
 * HTTP exactly as in Compose (no mocked HTTP). Nothing real is stored.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import type { InjectOptions, LightMyRequestResponse } from 'fastify';
import { sealedToJson, sealKey, parseKeyring, type Keyring } from '@ce/db/ai-key-seal';
import { loadRegistry } from '@ce/connectors/registry';
import { testFixture, TEST_FIXTURE_KIND } from '@ce/connectors/test-fixture/index';
import { buildApp } from '../../src/app.ts';
import { createApiAuth } from '../../src/auth.ts';
import type { ServiceDeps } from '../../src/deps.ts';
import { createIngestion, type Ingestion } from '../../src/ingestion/index.ts';
import { createObjectStore, type ObjectStore } from '../../src/ingestion/object-store.ts';
import { createApiMetrics, type ApiMetrics } from '../../src/metrics.ts';
import { activeOrganisations } from '../../src/tenancy/index.ts';
import { u8Fixture, type U8Fixture } from './fixture.ts';
import type { OrgName } from '../u2-fixture.ts';

export const SYSTEM_TOKENS = { worker: 'worker-token-for-u8-tests-only-0123456789' };

export interface U8Call {
  method?: InjectOptions['method'];
  url: string;
  host?: string;
  org?: OrgName;
  cookie?: string;
  token?: string;
  body?: unknown;
  payload?: InjectOptions['payload'];
  headers?: Record<string, string>;
  remoteAddress?: string;
}

export interface U8Api extends U8Fixture {
  app: Awaited<ReturnType<typeof buildApp>>;
  ingestion: Ingestion;
  store: ObjectStore;
  keyring: Keyring;
  metrics: ApiMetrics;
  logs: string[];
  /** The api's real address, as the worker's `API_INTERNAL_URL`. */
  apiUrl: string;
  clock: { now: Date };
  call(o: U8Call): Promise<LightMyRequestResponse>;
  signIn(org: OrgName, email: string, password: string): Promise<string>;
  ownerCookie(org: OrgName): Promise<string>;
  /** A person with the given own role and a session cookie. */
  personCookie(org: OrgName, role: string): Promise<{ id: string; cookie: string }>;
  /** A connection of the test kind whose credentials are `{ token }`, sealed for it. */
  connect(
    org: OrgName,
    token: string,
    o?: { scopes?: { scopeId: string; kind: string; label: string }[]; kindId?: string },
  ): Promise<string>;
  setPolicy(
    org: OrgName,
    policy: 'keep-raw-admin-only' | 'discard-raw-keep-excerpt',
  ): Promise<void>;
}

/** A multipart body with one `file` part, as a browser sends `POST /v1/uploads`. */
export function multipart(filename: string, bytes: Buffer | string) {
  const boundary = `----u8-${randomUUID()}`;
  const payload = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
        `Content-Type: application/octet-stream\r\n\r\n`,
    ),
    Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes, 'utf8'),
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  return { payload, contentType: `multipart/form-data; boundary=${boundary}` };
}

const cookieOf = (res: LightMyRequestResponse) =>
  ([] as string[])
    .concat(res.headers['set-cookie'] ?? [])
    .map((c) => c.split(';')[0])
    .join('; ');

export async function u8Api(
  o: { callbackBase?: string | null; testFlag?: boolean; garage?: boolean } = {},
): Promise<U8Api> {
  const f = await u8Fixture({ garage: o.garage ?? true });
  const g = f.garage;
  const store = createObjectStore({
    endpoint: g?.endpoint ?? 'http://127.0.0.1:9',
    publicUrl: g?.endpoint ?? 'http://127.0.0.1:9',
    region: g?.region ?? 'garage',
    bucket: g?.bucket ?? 'context-engine',
    accessKeyId: g?.accessKeyId ?? 'none',
    secretAccessKey: g?.secretAccessKey ?? 'none',
  });
  const keyring = parseKeyring(`1:${randomBytes(32).toString('base64')}`);
  const pool = new pg.Pool({ connectionString: f.t.url('ce_api'), max: 3 });
  const clock = { now: new Date() };
  const auth = createApiAuth({
    pool,
    db: f.db,
    secret: f.s.env.BETTER_AUTH_SECRET!,
    baseDomain: 'localhost',
    publicPort: 443,
    queue: f.queue,
  });
  const services: ServiceDeps = {
    db: f.db,
    sys: f.sys,
    auth,
    queue: f.queue,
    notify: f.notify,
    install: { installMode: 'hosted', hostingRegion: 'eu-west-2' },
    now: () => new Date(),
  };
  const metrics = createApiMetrics();
  const logs: string[] = [];
  const ingestion = createIngestion({
    db: f.db,
    queue: f.queue,
    notify: f.notify,
    store,
    keyring,
    connectors: loadRegistry({ testFlag: o.testFlag ?? true }),
    installMode: 'hosted',
    callbackBase: o.callbackBase === undefined ? 'https://ce.example.org' : o.callbackBase,
    organisations: () => activeOrganisations(services),
    registry: metrics.registry,
    log: (line) => void logs.push(JSON.stringify(line)),
    now: () => clock.now,
  });
  await ingestion.registerKinds();
  const app = await buildApp({
    db: f.db,
    auth,
    config: { baseDomain: 'localhost', publicPort: 443 },
    metrics,
    logStream: { write: (line: string) => void logs.push(line) },
    u2: { services, systemTokens: SYSTEM_TOKENS, authSecret: f.s.env.BETTER_AUTH_SECRET! },
    ai: { keyring },
    ingestion,
  });
  await app.listen({ host: '127.0.0.1', port: 0 });
  const apiUrl = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;

  const call = (c: U8Call) => {
    const method = c.method ?? 'GET';
    const host = c.host ?? `${c.org ?? 'acme'}.localhost`;
    const headers: Record<string, string> = { host, ...c.headers };
    if (c.cookie) headers.cookie = c.cookie;
    if (c.token) headers.authorization = `Bearer ${c.token}`;
    if (c.cookie && method !== 'GET' && !headers.origin) headers.origin = `https://${host}`;
    return app.inject({
      method,
      url: c.url,
      headers,
      remoteAddress: c.remoteAddress ?? '172.18.0.9',
      ...(c.payload !== undefined
        ? { payload: c.payload }
        : c.body !== undefined
          ? { payload: c.body as object }
          : {}),
    });
  };
  const signIn = async (org: OrgName, email: string, password: string) => {
    const res = await call({
      method: 'POST',
      url: '/api/auth/sign-in/email',
      org,
      headers: { origin: `https://${org}.localhost`, 'content-type': 'application/json' },
      body: { email, password },
    });
    if (res.statusCode !== 200) throw new Error(`sign-in failed: ${res.statusCode} ${res.body}`);
    return cookieOf(res);
  };

  return {
    ...f,
    app,
    ingestion,
    store,
    keyring,
    metrics,
    logs,
    apiUrl,
    clock,
    call,
    signIn,
    ownerCookie: (org) => signIn(org, f.s[org].ownerEmail, f.s[org].ownerPassword),
    async personCookie(org, role) {
      // Signed up through Better Auth (as the seed does), then given the role.
      const email = `p-${randomUUID().slice(0, 8)}@${org}.example`;
      const password = `pw-${randomUUID()}`;
      const { createAuth, seedSignUp } = await import('@ce/db/auth');
      const owner = createAuth({
        pool: f.t.pool('ce_migrate'),
        secret: f.s.env.BETTER_AUTH_SECRET!,
      });
      await seedSignUp.run({ organisationId: f.s[org].organisationId, role }, () =>
        owner.api.signUpEmail({ body: { email, password, name: `Generated ${role}` } }),
      );
      await f.su(`UPDATE "user" SET "emailVerified" = true WHERE email = $1`, [email]);
      const { rows } = await f.su(`SELECT id FROM "user" WHERE email = $1`, [email]);
      return { id: rows[0]!.id as string, cookie: await signIn(org, email, password) };
    },
    async connect(org, token, c = {}) {
      const id = randomUUID();
      const sealed = sealedToJson(
        sealKey(keyring, JSON.stringify({ token }), {
          organisationId: f.s[org].organisationId,
          credentialId: `connection:${id}`,
        }),
      );
      await f.su(
        `INSERT INTO connections (connection_id, organisation_id, kind_id, display_name, external_account_id, sealed_credentials, scopes, created_by)
         VALUES ($1, $2, $3, 'Generated connection', $4, $5, $6, $7)`,
        [
          id,
          f.s[org].organisationId,
          c.kindId ?? TEST_FIXTURE_KIND,
          `account-${token}-${id.slice(0, 8)}`,
          JSON.stringify(sealed),
          JSON.stringify(
            c.scopes ?? [{ scopeId: 'folder-1', kind: 'folder', label: 'Generated folder' }],
          ),
          f.s[org].ownerId,
        ],
      );
      return id;
    },
    async setPolicy(org, policy) {
      await f.su(
        `UPDATE organisation_settings SET sensitive_content_policy = $2 WHERE organisation_id = $1`,
        [f.s[org].organisationId, policy],
      );
    },
    async close() {
      testFixture.reset();
      await app.close();
      await pool.end();
      await f.close();
    },
  };
}
