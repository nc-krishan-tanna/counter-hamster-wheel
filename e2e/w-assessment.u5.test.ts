/**
 * U5 end-to-end check (code-generation plan Step 24; cicd-pipeline.md), against the running
 * containers through Caddy, with the same command shape as W7 (E2E_BASE_HOSTS=<A host>,<B host>,
 * E2E_CA_FILE and the SEED_* variables of the stack). A Contributor of organisation A previews a
 * change to a linked item while A has no AI model configured, and gets "assessment unavailable"
 * with the directly linked items; organisation B's Admin gets 404 on A's address for
 * /settings/risk.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { request as httpsRequest } from 'node:https';
import { beforeAll, describe, expect, it } from 'vitest';
import { seedEmail } from '../db/src/seed.ts';

const [hostA, hostB] = (process.env.E2E_BASE_HOSTS ?? '').split(',').map((h) => h.trim());
const port = Number(process.env.E2E_PORT || 443);
const ca = process.env.E2E_CA_FILE ? readFileSync(process.env.E2E_CA_FILE) : undefined;
const run = randomUUID().slice(0, 8);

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
  json: () => any; // eslint-disable-line @typescript-eslint/no-explicit-any
}

function call(
  host: string,
  method: string,
  path: string,
  o: { cookie?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<Reply> {
  const authority = `${host}${port === 443 ? '' : `:${port}`}`;
  const headers: Record<string, string> = {
    host: authority,
    accept: 'application/json',
    ...o.headers,
  };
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
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body,
            json: () => JSON.parse(body),
          }),
        );
      },
    );
    req.on('error', reject);
    req.setTimeout(40_000, () => req.destroy(new Error(`timeout: ${method} ${path}`)));
    if (payload) req.write(payload);
    req.end();
  });
}

const cookiesOf = (r: Reply) =>
  ([] as string[])
    .concat(r.headers['set-cookie'] ?? [])
    .map((c) => c.split(';')[0])
    .join('; ');

describe('U5: impact assessment through the containers', () => {
  if (!hostA || !hostB) throw new Error('E2E_BASE_HOSTS must name two hosts: <A>,<B>');
  const orgA = hostA.split('.')[0]!;
  const orgB = hostB.split('.')[0]!;
  let owner: string;
  let contributor: string;
  let adminB: string;
  let ownerId: string;

  const signIn = async (host: string, org: string, who: 'owner' | 'contributor') => {
    const res = await call(host, 'POST', '/api/auth/sign-in/email', {
      body: { email: seedEmail(who, org), password: seed(org, `${who.toUpperCase()}_PASSWORD`) },
    });
    expect(res.status, res.body).toBe(200);
    return cookiesOf(res);
  };
  const propose = (body: object) =>
    call(hostA, 'POST', '/v1/proposals', {
      cookie: owner,
      body,
      headers: { 'idempotency-key': randomUUID() },
    });
  const decide = (proposalId: string) =>
    call(hostA, 'POST', `/v1/proposals/${proposalId}/decisions`, {
      cookie: owner,
      body: { outcome: 'approve' },
      headers: { 'if-match': `"${proposalId}:open"` },
    });
  const create = async (title: string, linkTo?: string) => {
    const p = await propose({
      kind: 'create',
      reason: `U5 e2e ${run}`,
      changes: {
        title,
        type: 'process',
        content: `${title} content.`,
        owners: [{ kind: 'user', ref_id: ownerId }],
        ...(linkTo ? { addLinks: [{ toItemId: linkTo, linkType: 'relates-to' }] } : {}),
      },
    });
    expect(p.status, p.body).toBe(201);
    const d = await decide(p.json().proposalId);
    expect(d.status, d.body).toBe(201);
    return p.json().itemId as string;
  };

  beforeAll(async () => {
    owner = await signIn(hostA, orgA, 'owner');
    contributor = await signIn(hostA, orgA, 'contributor');
    adminB = await signIn(hostB, orgB, 'owner');
    ownerId = (await call(hostA, 'GET', '/v1/me', { cookie: owner })).json().id;
  });

  it("A's Contributor previews a change to a linked item and gets 'assessment unavailable' with the linked items", async () => {
    const model = await call(hostA, 'GET', '/v1/settings/ai-model', { cookie: owner });
    expect(model.json(), 'this check needs organisation A without an AI model').toMatchObject({
      configured: false,
    });
    const first = await create(`U5 packing ${run}`);
    const second = await create(`U5 shipping ${run}`, first);

    const res = await call(hostA, 'POST', '/v1/assessments', {
      cookie: contributor,
      body: {
        changes: [
          {
            action: 'update',
            itemId: first,
            typeKey: 'process',
            title: `U5 packing ${run}`,
            content: 'Pack orders within one hour.',
          },
        ],
      },
    });
    expect(res.status, res.body).toBe(200);
    const a = res.json();
    expect(a.status).toBe('contradiction-check-unavailable');
    expect(a.directlyAffected).toContain(second);
    expect(a).not.toHaveProperty('riskLevel');
  });

  it("organisation B's Admin gets 404 on A's address for /settings/risk", async () => {
    const res = await call(hostA, 'GET', '/v1/settings/risk', { cookie: adminB });
    expect(res.status, res.body).toBe(404);
  });
});
