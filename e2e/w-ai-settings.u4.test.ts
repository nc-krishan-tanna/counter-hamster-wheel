/**
 * U4 end-to-end check (cicd-pipeline.md, Tests in CI), against the running containers through
 * Caddy, with the same command shape as W7 (E2E_BASE_HOSTS=<A host>,<B host>, E2E_CA_FILE and the
 * SEED_* variables of the stack). An Admin of organisation A reads its AI model settings as
 * "not configured" with no key fields; organisation B's Admin gets 404 on A's address.
 */
import { readFileSync } from 'node:fs';
import { request as httpsRequest } from 'node:https';
import { beforeAll, describe, expect, it } from 'vitest';
import { seedEmail } from '../db/src/seed.ts';

const [hostA, hostB] = (process.env.E2E_BASE_HOSTS ?? '').split(',').map((h) => h.trim());
const port = Number(process.env.E2E_PORT || 443);
const ca = process.env.E2E_CA_FILE ? readFileSync(process.env.E2E_CA_FILE) : undefined;

const seed = (address: string, name: string) => {
  const key = `SEED_${address.toUpperCase().replace(/-/g, '_')}_${name}`;
  const value = process.env[key];
  if (!value) throw new Error(`${key} is not set`);
  return value;
};

interface Reply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

function call(
  host: string,
  method: string,
  path: string,
  o: { cookie?: string; body?: unknown } = {},
): Promise<Reply> {
  const authority = `${host}${port === 443 ? '' : `:${port}`}`;
  const headers: Record<string, string> = { host: authority, accept: 'application/json' };
  if (o.cookie) headers.cookie = o.cookie;
  if (method !== 'GET') headers.origin = `https://${authority}`;
  const payload = o.body === undefined ? undefined : JSON.stringify(o.body);
  if (payload) headers['content-type'] = 'application/json';
  const connect =
    process.env.E2E_CONNECT_HOST ?? (host.endsWith('.localhost') ? '127.0.0.1' : host);
  return new Promise((resolve, reject) => {
    const req = httpsRequest(
      { host: connect, port, servername: host, method, path, headers, ca },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      },
    );
    req.on('error', reject);
    req.setTimeout(10_000, () => req.destroy(new Error(`timeout: ${method} ${path}`)));
    if (payload) req.write(payload);
    req.end();
  });
}

const cookiesOf = (r: Reply) =>
  ([] as string[])
    .concat(r.headers['set-cookie'] ?? [])
    .map((c) => c.split(';')[0])
    .join('; ');

describe('U4: AI model settings through the containers', () => {
  if (!hostA || !hostB) throw new Error('E2E_BASE_HOSTS must name two hosts: <A>,<B>');
  const orgA = hostA.split('.')[0]!;
  const orgB = hostB.split('.')[0]!;
  let adminA: string;
  let adminB: string;

  const signIn = async (host: string, org: string) => {
    const res = await call(host, 'POST', '/api/auth/sign-in/email', {
      body: { email: seedEmail('owner', org), password: seed(org, 'OWNER_PASSWORD') },
    });
    expect(res.status, res.body).toBe(200);
    return cookiesOf(res);
  };

  beforeAll(async () => {
    adminA = await signIn(hostA, orgA);
    adminB = await signIn(hostB, orgB);
  });

  it("organisation A's Admin reads not configured, with no key fields", async () => {
    const res = await call(hostA, 'GET', '/v1/settings/ai-model', { cookie: adminA });
    expect(res.status, res.body).toBe(200);
    expect(JSON.parse(res.body)).toMatchObject({ configured: false });
    expect(res.body).not.toMatch(/"key"|keyStatus|credential/i);
  });

  it("organisation B's Admin gets 404 on A's address", async () => {
    const res = await call(hostA, 'GET', '/v1/settings/ai-model', { cookie: adminB });
    expect(res.status, res.body).toBe(404);
  });
});
