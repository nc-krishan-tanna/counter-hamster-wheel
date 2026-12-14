/**
 * U14 end-to-end check (code-generation plan Step 26; cicd-pipeline.md), against the running
 * containers through Caddy, with the same command shape as W7 (E2E_BASE_HOSTS=<A host>,<B host>,
 * E2E_CA_FILE and the SEED_* variables of the stack). While organisation A has no AI model, a person
 * of A searches and sees labelled results, asks and gets "cannot answer right now" with the results,
 * opens a conversation and reads it back; a Contributor describing a change gets the same
 * `unavailable` reply with the results (WF3 step 3: no model, no impact and no draft); a person of
 * organisation B gets 404 on A's conversation.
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

describe('U14: knowledge query through the containers', () => {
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
  const create = async (title: string) => {
    const p = await call(hostA, 'POST', '/v1/proposals', {
      cookie: owner,
      body: {
        kind: 'create',
        reason: `U14 e2e ${run}`,
        changes: {
          title,
          type: 'process',
          content: `${title} content.`,
          owners: [{ kind: 'user', ref_id: ownerId }],
        },
      },
      headers: { 'idempotency-key': randomUUID() },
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

  it('A: labelled search, unavailable answer and conversations with no AI model; B gets 404', async () => {
    const model = await call(hostA, 'GET', '/v1/settings/ai-model', { cookie: owner });
    expect(model.json(), 'this check needs organisation A without an AI model').toMatchObject({
      configured: false,
    });
    const word = `zeppelin${run}`;
    const itemId = await create(`U14 ${word} refunds`);

    const search = await call(hostA, 'GET', `/v1/query/search?q=${word}`, { cookie: contributor });
    expect(search.status, search.body).toBe(200);
    expect(search.json().results).toEqual([
      expect.objectContaining({
        itemId,
        freshness: 'fresh',
        pendingChange: false,
        url: expect.stringContaining(`/#/items/${itemId}`),
        owners: [expect.objectContaining({ ref_id: ownerId, name: expect.any(String) })],
      }),
    ]);

    const answer = await call(hostA, 'POST', '/v1/query/answers', {
      cookie: contributor,
      body: { question: `How do ${word} refunds work?` },
    });
    expect(answer.status, answer.body).toBe(200);
    expect(answer.json()).toMatchObject({
      status: 'unavailable',
      aiGenerated: false,
      citations: [],
    });
    expect(answer.json().results.map((r: { itemId: string }) => r.itemId)).toContain(itemId);

    const started = await call(hostA, 'POST', '/v1/conversations', {
      cookie: contributor,
      body: { text: `The ${word} refunds should take 14 days.` },
    });
    expect(started.status, started.body).toBe(201);
    const { conversation, messages } = started.json();
    expect(messages[1]).toMatchObject({ kind: 'unavailable' });
    expect(messages[1].results.map((r: { itemId: string }) => r.itemId)).toContain(itemId);
    const id = conversation.conversationId as string;

    const read = await call(hostA, 'GET', `/v1/conversations/${id}`, { cookie: contributor });
    expect(read.status, read.body).toBe(200);
    expect(read.json().messages).toHaveLength(2);
    expect((await call(hostA, 'GET', `/v1/conversations/${id}`, { cookie: owner })).status).toBe(
      404,
    );
    expect((await call(hostB, 'GET', `/v1/conversations/${id}`, { cookie: adminB })).status).toBe(
      404,
    );

    const deleted = await call(hostA, 'DELETE', `/v1/conversations/${id}`, { cookie: contributor });
    expect(deleted.status, deleted.body).toBe(204);
  });
});
