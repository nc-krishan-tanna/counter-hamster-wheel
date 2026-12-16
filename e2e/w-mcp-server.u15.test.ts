/**
 * U15 end-to-end check (cicd-pipeline.md), against the running containers through Caddy, with the
 * same command shape as W7 (E2E_BASE_HOSTS=<A host>,<B host>, E2E_CA_FILE and the SEED_* variables
 * of the stack). While organisation A has no AI model, its Admin creates a Reader and a Contributor
 * agent; each lists its tools over /mcp; the Contributor proposes a change, which waits in the
 * owner's inbox; the Reader's propose is refused; `ask` answers `unavailable` with the search
 * results; both agents are revoked and a revoked key gets 401.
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
  o: { cookie?: string; token?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<Reply> {
  const authority = `${host}${port === 443 ? '' : `:${port}`}`;
  const headers: Record<string, string> = {
    host: authority,
    accept: 'application/json',
    ...o.headers,
  };
  if (o.cookie) headers.cookie = o.cookie;
  if (o.token) headers.authorization = `Bearer ${o.token}`;
  if (method !== 'GET' && o.cookie) headers.origin = `https://${authority}`;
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

describe('U15: AI agents over MCP through the containers', () => {
  if (!hostA || !hostB) throw new Error('E2E_BASE_HOSTS must name two hosts: <A>,<B>');
  const orgA = hostA.split('.')[0]!;
  let owner: string;
  let ownerId: string;

  const signIn = async (host: string, org: string, who: 'owner' | 'contributor') => {
    const res = await call(host, 'POST', '/api/auth/sign-in/email', {
      body: { email: seedEmail(who, org), password: seed(org, `${who.toUpperCase()}_PASSWORD`) },
    });
    expect(res.status, res.body).toBe(200);
    return cookiesOf(res);
  };
  const mcp = (token: string, method: string, params: object) =>
    call(hostA, 'POST', '/mcp', {
      token,
      headers: { accept: 'application/json, text/event-stream' },
      body: { jsonrpc: '2.0', id: 1, method, params },
    });
  const tool = async (token: string, name: string, args: object) => {
    const res = await mcp(token, 'tools/call', { name, arguments: args });
    expect(res.status, res.body).toBe(200);
    const result = res.json().result as { isError?: boolean; content: { text: string }[] };
    return { isError: result.isError === true, text: result.content[0]!.text };
  };
  const agent = async (role: 'Reader' | 'Contributor') => {
    const res = await call(hostA, 'POST', '/v1/service-accounts', {
      cookie: owner,
      body: { name: `U15 ${role} ${run}`, role },
    });
    expect(res.status, res.body).toBe(201);
    return res.json() as { serviceAccountId: string; token: string };
  };

  beforeAll(async () => {
    owner = await signIn(hostA, orgA, 'owner');
    ownerId = (await call(hostA, 'GET', '/v1/me', { cookie: owner })).json().id;
  });

  it('A: agents list tools by role, propose for review, ask without a model, and stop when revoked', async () => {
    const model = await call(hostA, 'GET', '/v1/settings/ai-model', { cookie: owner });
    expect(model.json(), 'this check needs organisation A without an AI model').toMatchObject({
      configured: false,
    });
    const word = `zeppelin${run}`;
    const created = await call(hostA, 'POST', '/v1/proposals', {
      cookie: owner,
      headers: { 'idempotency-key': randomUUID() },
      body: {
        kind: 'create',
        reason: `U15 e2e ${run}`,
        changes: {
          title: `U15 ${word} rule`,
          type: 'process',
          content: `${word} content.`,
          owners: [{ kind: 'user', ref_id: ownerId }],
        },
      },
    });
    expect(created.status, created.body).toBe(201);
    const { itemId, proposalId } = created.json() as { itemId: string; proposalId: string };
    const approved = await call(hostA, 'POST', `/v1/proposals/${proposalId}/decisions`, {
      cookie: owner,
      body: { outcome: 'approve' },
      headers: { 'if-match': `"${proposalId}:open"` },
    });
    expect(approved.status, approved.body).toBe(201);

    const reader = await agent('Reader');
    const contributor = await agent('Contributor');
    const names = async (token: string) => {
      const res = await mcp(token, 'tools/list', {});
      expect(res.status, res.body).toBe(200);
      return (res.json().result.tools as { name: string }[]).map((t) => t.name).sort();
    };
    expect(await names(reader.token)).toEqual([
      'ask',
      'get_item',
      'get_item_links',
      'search_knowledge',
    ]);
    expect(await names(contributor.token)).toEqual([
      'ask',
      'get_item',
      'get_item_links',
      'propose_change',
      'search_knowledge',
    ]);

    const item = JSON.parse((await tool(reader.token, 'get_item', { itemId })).text);
    const change = {
      kind: 'change',
      itemId,
      baseVersionId: item.version.versionId,
      reason: `U15 e2e ${run}`,
      changes: { content: `${word} new content.` },
      idempotencyKey: randomUUID(),
    };
    const proposed = await tool(contributor.token, 'propose_change', change);
    expect(proposed.isError, proposed.text).toBe(false);
    const p = JSON.parse(proposed.text) as { proposalId: string; status: string; origin: string };
    expect(p).toMatchObject({ status: 'open', origin: 'ai-agent' });
    const inbox = await call(hostA, 'GET', '/v1/proposals?status=open&limit=50', { cookie: owner });
    expect(inbox.status, inbox.body).toBe(200);
    expect(inbox.json().proposals).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ proposalId: p.proposalId, origin: 'ai-agent', status: 'open' }),
      ]),
    );

    const refused = await tool(reader.token, 'propose_change', {
      ...change,
      idempotencyKey: randomUUID(),
    });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain('not found');

    const asked = await tool(reader.token, 'ask', { question: word });
    expect(asked.isError, asked.text).toBe(false);
    const answer = JSON.parse(asked.text) as { status: string; results: { itemId: string }[] };
    expect(answer.status).toBe('unavailable');
    expect(answer.results.map((r) => r.itemId)).toContain(itemId);

    for (const a of [reader, contributor]) {
      const gone = await call(hostA, 'DELETE', `/v1/service-accounts/${a.serviceAccountId}`, {
        cookie: owner,
      });
      expect(gone.status, gone.body).toBe(204);
    }
    const after = await mcp(reader.token, 'tools/list', {});
    expect(after.status).toBe(401);
  });
});
