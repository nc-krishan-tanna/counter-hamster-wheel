/**
 * U6 end-to-end check (cicd-pipeline.md, Tests in CI), against the running containers through
 * Caddy, with the same command shape as W7 (E2E_BASE_HOSTS=<A host>,<B host>, E2E_CA_FILE and the
 * SEED_* variables of the stack). A contributor raises a change; the owner asks for changes; the
 * contributor resubmits; the owner approves; another proposal is withdrawn; a draft is kept and
 * submitted; organisation B gets 404 on A's proposal.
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

describe('U6: the proposal workflow through the containers', () => {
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
  const as = (
    cookie: string,
    method: string,
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
  ) => call(hostA, method, path, { cookie, body, headers });
  const owned = (title: string) => ({
    title,
    type: 'process',
    content: `${title} content.`,
    owners: [{ kind: 'user', ref_id: ownerId }],
  });

  beforeAll(async () => {
    owner = await signIn(hostA, orgA, 'owner');
    contributor = await signIn(hostA, orgA, 'contributor');
    adminB = await signIn(hostB, orgB, 'owner');
    ownerId = (await call(hostA, 'GET', '/v1/me', { cookie: owner })).json().id;
  });

  it('request changes, resubmit, approve; withdraw; B sees none of it', async () => {
    const raised = await as(
      contributor,
      'POST',
      '/v1/proposals',
      {
        kind: 'create',
        reason: `U6 e2e ${run}`,
        changes: owned(`U6 flow ${run}`),
      },
      { 'idempotency-key': randomUUID() },
    );
    expect(raised.status, raised.body).toBe(201);
    const id = raised.json().proposalId as string;

    const asked = await as(
      owner,
      'POST',
      `/v1/proposals/${id}/decisions`,
      { outcome: 'request-changes', comment: 'Tighten it' },
      { 'if-match': `"${id}:open"` },
    );
    expect(asked.status, asked.body).toBe(201);
    const resubmitted = await as(
      contributor,
      'PUT',
      `/v1/proposals/${id}`,
      { changes: owned(`U6 flow ${run} v2`) },
      { 'if-match': asked.headers.etag as string },
    );
    expect(resubmitted.status, resubmitted.body).toBe(200);
    expect(resubmitted.json()).toMatchObject({ status: 'open', revision: 2 });

    const page = await as(owner, 'GET', `/v1/proposals/${id}`);
    expect(page.status).toBe(200);
    expect(page.json().changeRequests).toHaveLength(1);
    const approved = await as(
      owner,
      'POST',
      `/v1/proposals/${id}/decisions`,
      { outcome: 'approve' },
      { 'if-match': resubmitted.headers.etag as string },
    );
    expect(approved.status, approved.body).toBe(201);
    expect(approved.json().proposal.status).toBe('approved');

    const other = await as(
      contributor,
      'POST',
      '/v1/proposals',
      { kind: 'create', reason: `U6 e2e ${run}`, changes: owned(`U6 withdraw ${run}`) },
      { 'idempotency-key': randomUUID() },
    );
    const withdrawn = await as(
      contributor,
      'POST',
      `/v1/proposals/${other.json().proposalId}/withdrawal`,
    );
    expect(withdrawn.status, withdrawn.body).toBe(200);

    expect((await call(hostB, 'GET', `/v1/proposals/${id}`, { cookie: adminB })).status).toBe(404);
  });

  it('a draft is private and becomes a proposal when submitted', async () => {
    const made = await as(contributor, 'POST', '/v1/drafts', {
      kind: 'create',
      changes: owned(`U6 draft ${run}`),
      reason: 'Kept for later',
    });
    expect(made.status, made.body).toBe(201);
    const draftId = made.json().draftId as string;
    expect((await as(owner, 'GET', `/v1/drafts/${draftId}`)).status).toBe(404);
    const submitted = await as(
      contributor,
      'POST',
      `/v1/drafts/${draftId}/submission`,
      {},
      { 'idempotency-key': randomUUID() },
    );
    expect(submitted.status, submitted.body).toBe(201);
    expect((await as(contributor, 'GET', `/v1/drafts/${draftId}`)).status).toBe(404);
  });
});
