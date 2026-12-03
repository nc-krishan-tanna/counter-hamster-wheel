/**
 * U7 end-to-end check (code-generation plan Step 26; cicd-pipeline.md), against the running
 * containers through Caddy, with the same command shape as W7 (E2E_BASE_HOSTS=<A host>,<B host>,
 * E2E_CA_FILE and the SEED_* variables of the stack). An owner sees an item needing review in
 * GET /me/items/attention, confirms it "still correct", and the list shows the new due date; a
 * Reader's confirmation is refused; the inbox answers for a signed-in person.
 *
 * The public API cannot make an item stale without waiting a day, so the item has a 1-day review
 * period and shows as due soon; the stale state itself is covered by the api's tests.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { request as httpsRequest } from 'node:https';
import { beforeAll, describe, expect, it } from 'vitest';
import { seedEmail } from '../db/src/seed.ts';

const [hostA] = (process.env.E2E_BASE_HOSTS ?? '').split(',').map((h) => h.trim());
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

interface Entry {
  itemId: string;
  dueAt: string;
  state: string;
}

describe('U7: freshness through the containers', () => {
  if (!hostA) throw new Error('E2E_BASE_HOSTS must name two hosts: <A>,<B>');
  const orgA = hostA.split('.')[0]!;
  let owner: string;
  let contributor: string;
  let ownerId: string;
  let contributorId: string;
  let itemId: string;

  const signIn = async (who: 'owner' | 'contributor') => {
    const res = await call(hostA, 'POST', '/api/auth/sign-in/email', {
      body: { email: seedEmail(who, orgA), password: seed(orgA, `${who.toUpperCase()}_PASSWORD`) },
    });
    expect(res.status, res.body).toBe(200);
    return cookiesOf(res);
  };
  const attention = async () =>
    (await call(hostA, 'GET', '/v1/me/items/attention', { cookie: owner })).json() as {
      entries: Entry[];
      upToDate: boolean;
    };
  const setRole = (role: string) =>
    call(hostA, 'PATCH', `/v1/users/${contributorId}`, { cookie: owner, body: { role } });

  beforeAll(async () => {
    owner = await signIn('owner');
    contributor = await signIn('contributor');
    ownerId = (await call(hostA, 'GET', '/v1/me', { cookie: owner })).json().id;
    contributorId = (await call(hostA, 'GET', '/v1/me', { cookie: contributor })).json().id;
    const p = await call(hostA, 'POST', '/v1/proposals', {
      cookie: owner,
      headers: { 'idempotency-key': randomUUID() },
      body: {
        kind: 'create',
        reason: `U7 e2e ${run}`,
        changes: {
          title: `U7 returns ${run}`,
          type: 'process',
          content: 'Returns are checked within one day.',
          owners: [{ kind: 'user', ref_id: ownerId }],
          reviewPeriodDays: 1,
        },
      },
    });
    expect(p.status, p.body).toBe(201);
    const d = await call(hostA, 'POST', `/v1/proposals/${p.json().proposalId}/decisions`, {
      cookie: owner,
      body: { outcome: 'approve' },
      headers: { 'if-match': `"${p.json().proposalId}:open"` },
    });
    expect(d.status, d.body).toBe(201);
    itemId = p.json().itemId;
  });

  it('the owner sees the item in their list, confirms it, and the list shows the new due date', async () => {
    const before = (await attention()).entries.find((e) => e.itemId === itemId);
    expect(before).toMatchObject({ state: 'due-soon' });
    const res = await call(hostA, 'POST', `/v1/items/${itemId}/confirmations`, { cookie: owner });
    expect(res.status, res.body).toBe(201);
    expect(Date.parse(res.json().dueAt)).toBeGreaterThanOrEqual(Date.parse(before!.dueAt));
    const after = (await attention()).entries.find((e) => e.itemId === itemId);
    expect(after?.dueAt).toBe(res.json().dueAt);
  });

  it("a Reader's confirmation is refused", async () => {
    expect((await setRole('Reader')).status).toBe(200);
    try {
      const res = await call(hostA, 'POST', `/v1/items/${itemId}/confirmations`, {
        cookie: contributor,
      });
      expect(res.status, res.body).toBe(403);
    } finally {
      expect((await setRole('Contributor')).status).toBe(200);
    }
  });

  it('the inbox answers for a signed-in person', async () => {
    const res = await call(hostA, 'GET', '/v1/notifications', { cookie: owner });
    expect(res.status, res.body).toBe(200);
    expect(res.json()).toHaveProperty('notifications');
    expect(res.json()).toHaveProperty('nextCursor');
  });
});
