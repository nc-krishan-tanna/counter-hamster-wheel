/**
 * W9 for U3 (code-generation plan Step 16), against the running containers through Caddy. Same
 * command shape as W7 and W8 (unit-test-instructions.md): E2E_BASE_HOSTS, E2E_CA_FILE and the
 * SEED_* variables of the stack.
 *
 * A context with an approval rule and an item inside it; the right approver decides; a second
 * approval on an out-of-date base is refused; two items linked show both ends; an archived item
 * shows "archived" on the other; history shows who, when and why with before/after; the only owner
 * deactivated leaves the item "unowned"; search finds the item and not the archived one; the map
 * pages back consistently.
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

describe('W9: the knowledge graph through the containers', () => {
  if (!hostA) throw new Error('E2E_BASE_HOSTS must name the acme host, e.g. acme.localhost');
  const org = hostA.split('.')[0]!;
  let owner: string;
  let contributor: string;
  let ownerId: string;
  let contributorId: string;
  let context: string;
  let rule: string;
  let other: string;

  const signIn = async (who: 'owner' | 'contributor') => {
    const res = await call(hostA, 'POST', '/api/auth/sign-in/email', {
      body: {
        email: seedEmail(who, org),
        password: seed(org, `${who.toUpperCase()}_PASSWORD`),
      },
    });
    expect(res.status, res.body).toBe(200);
    return cookiesOf(res);
  };
  const propose = (cookie: string, body: object) =>
    call(hostA, 'POST', '/v1/proposals', {
      cookie,
      body,
      headers: { 'idempotency-key': randomUUID() },
    });
  const decide = (cookie: string, proposalId: string) =>
    call(hostA, 'POST', `/v1/proposals/${proposalId}/decisions`, {
      cookie,
      body: { outcome: 'approve' },
      headers: { 'if-match': `"${proposalId}:open"` },
    });
  const versionOf = async (itemId: string) =>
    (await call(hostA, 'GET', `/v1/items/${itemId}`, { cookie: owner })).json().version
      .versionId as string;
  const create = async (cookie: string, changes: object) => {
    const p = await propose(cookie, { kind: 'create', reason: `W9 ${run}`, changes });
    expect(p.status, p.body).toBe(201);
    return p.json() as { proposalId: string; itemId: string };
  };
  const change = async (itemId: string, changes: object, reason = `W9 ${run}`) => {
    const p = await propose(owner, {
      kind: 'change',
      itemId,
      baseVersionId: await versionOf(itemId),
      reason,
      changes,
    });
    expect(p.status, p.body).toBe(201);
    const d = await decide(owner, p.json().proposalId);
    expect(d.status, d.body).toBe(201);
  };

  beforeAll(async () => {
    owner = await signIn('owner');
    contributor = await signIn('contributor');
    ownerId = (await call(hostA, 'GET', '/v1/me', { cookie: owner })).json().id;
    contributorId = (await call(hostA, 'GET', '/v1/me', { cookie: contributor })).json().id;
  });

  it('a context with an approval rule holds an item, and only the right approver decides', async () => {
    const ctx = await create(owner, {
      title: `W9 context ${run}`,
      type: 'context',
      content: 'Rules for the W9 check.',
      owners: [{ kind: 'user', ref_id: ownerId }],
      approvalRule: 'item-owners-only',
    });
    expect((await decide(owner, ctx.proposalId)).status).toBe(201);
    context = ctx.itemId;

    const item = await create(owner, {
      title: `W9 discount rule ${run}`,
      type: 'business-rule-or-policy',
      content: `Discounts above 20 percent need finance sign-off ${run}.`,
      owners: [{ kind: 'user', ref_id: ownerId }],
      addLinks: [{ toItemId: context, linkType: 'in-context' }],
    });
    const refused = await decide(contributor, item.proposalId);
    expect(refused.status).toBe(403);
    expect(refused.json().code).toBe('not-an-approver');
    expect((await decide(owner, item.proposalId)).status).toBe(201);
    rule = item.itemId;
  });

  it('refuses a second approval on an out-of-date base', async () => {
    const base = await versionOf(rule);
    const first = await propose(owner, {
      kind: 'change',
      itemId: rule,
      baseVersionId: base,
      reason: 'first',
      changes: { why: 'Margins' },
    });
    const second = await propose(owner, {
      kind: 'change',
      itemId: rule,
      baseVersionId: base,
      reason: 'second',
      changes: { why: 'Fraud' },
    });
    expect((await decide(owner, first.json().proposalId)).status).toBe(201);
    const stale = await decide(owner, second.json().proposalId);
    expect(stale.status).toBe(409);
    expect(stale.json().code).toBe('proposal-out-of-date');
  });

  it('links two items so both ends show it, and an archived end shows "archived"', async () => {
    const o = await create(owner, {
      title: `W9 old pricing ${run}`,
      type: 'process',
      content: 'Old pricing process.',
      owners: [{ kind: 'user', ref_id: ownerId }],
    });
    expect((await decide(owner, o.proposalId)).status).toBe(201);
    other = o.itemId;
    await change(rule, { addLinks: [{ toItemId: other, linkType: 'supersedes' }] });
    const fromOther = (
      await call(hostA, 'GET', `/v1/items/${other}/links`, { cookie: owner })
    ).json();
    expect(fromOther.links).toEqual([
      expect.objectContaining({ itemId: rule, direction: 'incoming' }),
    ]);
    await change(other, { status: 'archived' });
    const fromRule = (
      await call(hostA, 'GET', `/v1/items/${rule}/links`, { cookie: owner })
    ).json();
    expect(fromRule.links).toEqual(
      expect.arrayContaining([expect.objectContaining({ itemId: other, state: 'archived' })]),
    );
  });

  it('shows who, when and why with the before and after', async () => {
    const h = (await call(hostA, 'GET', `/v1/items/${rule}/versions`, { cookie: owner })).json();
    const latest = h.entries.find((e: { kind: string }) => e.kind === 'version');
    expect(latest).toMatchObject({ approvedBy: ownerId, reason: `W9 ${run}` });
    expect(latest.at).toEqual(expect.any(String));
    expect(latest.changes.map((c: { text: string }) => c.text)).toContain(
      `Link "supersedes" to "W9 old pricing ${run}" added.`,
    );
  });

  it('search finds the item and not the archived one', async () => {
    const results = (
      await call(hostA, 'GET', `/v1/query/search?q=${encodeURIComponent(`${run}`)}`, {
        cookie: owner,
      })
    ).json().results;
    const ids = results.map((r: { itemId: string }) => r.itemId);
    expect(ids).toContain(rule);
    expect(ids).not.toContain(other);
  });

  it('the map pages back consistently', async () => {
    const first = (await call(hostA, 'GET', '/v1/graph?limit=2', { cookie: owner })).json();
    const seen = new Set<string>(first.items.map((i: { itemId: string }) => i.itemId));
    let cursor: string | null = first.nextCursor;
    while (cursor) {
      const page = (
        await call(hostA, 'GET', `/v1/graph?limit=2&cursor=${encodeURIComponent(cursor)}`, {
          cookie: owner,
        })
      ).json();
      expect(page.asOf).toBe(first.asOf);
      for (const i of page.items) {
        expect(seen.has(i.itemId)).toBe(false);
        seen.add(i.itemId);
      }
      cursor = page.nextCursor;
    }
    expect(seen.has(rule)).toBe(true);
    expect(seen.has(other)).toBe(false);
  });

  it('deactivating the only owner leaves the item "unowned"', async () => {
    const p = await create(contributor, {
      title: `W9 contributor's item ${run}`,
      type: 'process',
      content: 'Owned by the contributor only.',
      owners: [{ kind: 'user', ref_id: contributorId }],
    });
    expect((await decide(contributor, p.proposalId)).status).toBe(201);
    const off = await call(hostA, 'PATCH', `/v1/users/${contributorId}`, {
      cookie: owner,
      body: { status: 'deactivated' },
    });
    expect(off.status, off.body).toBe(200);
    try {
      let unowned = false;
      for (let i = 0; i < 30 && !unowned; i += 1) {
        await new Promise((r) => setTimeout(r, 1000));
        unowned = (await call(hostA, 'GET', `/v1/items/${p.itemId}`, { cookie: owner })).json()
          .unowned;
      }
      expect(unowned).toBe(true);
    } finally {
      // Leave the seeded contributor as W7 and W8 expect it.
      await call(hostA, 'PATCH', `/v1/users/${contributorId}`, {
        cookie: owner,
        body: { status: 'active' },
      });
    }
  }, 60_000);
});
