/**
 * U17 end-to-end check (code-generation plan Step 24; cicd-pipeline.md), against the running
 * containers through Caddy, with the same command shape as W7 (E2E_BASE_HOSTS=<A host>,<B host>,
 * E2E_CA_FILE and the SEED_* variables of the stack). While organisation A has no AI model, a
 * Contributor of A makes a sandbox and gets "assessment unavailable" with the directly linked
 * items, runs a scenario and gets `unavailable`, turns the sandbox into a proposal and sees it in
 * the proposals list; a person of organisation B gets 404 on A's sandbox.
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

describe('U17: simulation through the containers', () => {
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
  const create = async (title: string, linkTo?: string) => {
    const p = await propose({
      kind: 'create',
      reason: `U17 e2e ${run}`,
      changes: {
        title,
        type: 'process',
        content: `${title} content.`,
        owners: [{ kind: 'user', ref_id: ownerId }],
        ...(linkTo ? { addLinks: [{ toItemId: linkTo, linkType: 'relates-to' }] } : {}),
      },
    });
    expect(p.status, p.body).toBe(201);
    const d = await call(hostA, 'POST', `/v1/proposals/${p.json().proposalId}/decisions`, {
      cookie: owner,
      body: { outcome: 'approve' },
      headers: { 'if-match': `"${p.json().proposalId}:open"` },
    });
    expect(d.status, d.body).toBe(201);
    return p.json().itemId as string;
  };

  beforeAll(async () => {
    owner = await signIn(hostA, orgA, 'owner');
    contributor = await signIn(hostA, orgA, 'contributor');
    adminB = await signIn(hostB, orgB, 'owner');
    ownerId = (await call(hostA, 'GET', '/v1/me', { cookie: owner })).json().id;
  });

  it('A: sandbox, scenario and conversion with no AI model; B gets 404', async () => {
    const model = await call(hostA, 'GET', '/v1/settings/ai-model', { cookie: owner });
    expect(model.json(), 'this check needs organisation A without an AI model').toMatchObject({
      configured: false,
    });
    const first = await create(`U17 packing ${run}`);
    const second = await create(`U17 shipping ${run}`, first);

    const made = await call(hostA, 'POST', '/v1/sandboxes', {
      cookie: contributor,
      body: {
        changes: [
          {
            action: 'update',
            itemId: first,
            typeKey: 'process',
            title: `U17 packing ${run}`,
            content: 'Pack orders within one hour.',
          },
        ],
      },
    });
    expect(made.status, made.body).toBe(201);
    const sandbox = made.json();
    expect(sandbox.assessment.status).toBe('contradiction-check-unavailable');
    expect(sandbox.assessment.directlyAffected).toContain(second);

    const scenario = await call(hostA, 'POST', `/v1/sandboxes/${sandbox.sandboxId}/scenarios`, {
      cookie: contributor,
      body: { processItemId: first, prompt: 'A customer asks about packing.' },
    });
    expect(scenario.status, scenario.body).toBe(200);
    expect(scenario.json().status).toBe('unavailable');

    const crossed = await call(hostB, 'POST', `/v1/sandboxes/${sandbox.sandboxId}/scenarios`, {
      cookie: adminB,
      body: { processItemId: first, prompt: 'Not mine.' },
    });
    expect(crossed.status, crossed.body).toBe(404);

    const draft = await call(hostA, 'POST', `/v1/sandboxes/${sandbox.sandboxId}/draft`, {
      cookie: contributor,
      body: { reason: `U17 e2e ${run}` },
      headers: { 'idempotency-key': randomUUID() },
    });
    expect(draft.status, draft.body).toBe(201);
    const proposalId = draft.json().proposals[0].proposalId as string;
    const list = await call(hostA, 'GET', '/v1/proposals?status=open', { cookie: contributor });
    expect(list.json().proposals.map((p: { proposalId: string }) => p.proposalId)).toContain(
      proposalId,
    );
  });
});
