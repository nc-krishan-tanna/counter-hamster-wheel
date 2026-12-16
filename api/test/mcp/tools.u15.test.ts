import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { hitLimit, LIMITS } from '../../src/access/rate-limits.ts';
import { parseKeyring } from '../../src/ai-gateway/seal.ts';
import { statementTimeoutMs } from '../../src/db/with-organisation.ts';
import { insertApprovedItem, type ItemFixture } from '../../../test/fixtures.ts';
import { startStubProvider, type StubProvider } from '../../../test/stub-model-provider.ts';
import { u2Api, type U2Api } from '../http/u2-harness.ts';
import { saveModel, u14Replies } from '../query/api-helpers.ts';

/**
 * U15 tools by role, `ask`, limits, the tool deadline and per-call logs (SD3, SD4, SD7, PD2, PD3,
 * RD3, OD1; AC2.11.1 to AC2.11.3, AC4.1.1 to AC4.1.3).
 */
describe('U15 MCP tools', () => {
  let f: U2Api;
  let stub: StubProvider;
  let admin: string;
  let rule: ItemFixture;
  let reader: { serviceAccountId: string; token: string; name: string };
  let contributor: { serviceAccountId: string; token: string; name: string };

  const rpc = async (token: string, method: string, params: object, org = 'acme' as const) => {
    const res = await f.call({
      method: 'POST',
      url: '/mcp',
      org,
      token,
      headers: {
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
      },
      body: { jsonrpc: '2.0', id: 1, method, params },
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json() as { result?: Record<string, unknown>; error?: { message: string } };
  };
  /** `tools/call`: the result, its text, and the text parsed when it is JSON. */
  const call = async (token: string, name: string, args: object) => {
    const { result } = await rpc(token, 'tools/call', { name, arguments: args });
    const r = result as { isError?: boolean; content: { text: string }[] };
    const text = r.content[0]!.text;
    let json: Record<string, unknown> | undefined;
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      json = undefined;
    }
    return { isError: r.isError === true, text, json: json ?? {} };
  };
  const toolNames = async (token: string) =>
    ((await rpc(token, 'tools/list', {})).result!.tools as { name: string }[])
      .map((t) => t.name)
      .sort();
  const toolLines = () =>
    f.logs
      .map((l) => JSON.parse(l) as Record<string, unknown>)
      .filter((l) => l.event === 'mcp_tool');
  const proposals = async () =>
    Number(
      (
        await f.su('SELECT count(*)::int AS n FROM proposals WHERE organisation_id = $1', [
          f.s.acme.organisationId,
        ])
      ).rows[0]!.n,
    );
  const makeAgent = async (role: 'Reader' | 'Contributor') => {
    const name = `${role} agent ${randomUUID().slice(0, 8)}`;
    const res = await f.call({
      method: 'POST',
      url: '/v1/service-accounts',
      cookie: admin,
      body: { name, role },
    });
    expect(res.statusCode, res.body).toBe(201);
    return { ...(res.json() as { serviceAccountId: string; token: string }), name };
  };

  beforeAll(async () => {
    stub = await startStubProvider();
    stub.respond = u14Replies;
    f = await u2Api({
      ai: {
        keyring: parseKeyring(`1:${randomBytes(32).toString('base64')}`),
        providerBaseURL: { anthropic: `${stub.url}/v1` },
      },
    });
    admin = await f.ownerCookie('acme');
    await saveModel(f, admin);
    rule = await insertApprovedItem(f.t, f.s.acme, {
      title: 'Refund rule',
      content: 'Refunds are paid within 30 days.',
    });
    reader = await makeAgent('Reader');
    contributor = await makeAgent('Contributor');
  });
  afterAll(async () => {
    await f.close();
    await stub.close();
  });
  beforeEach(async () => {
    stub.mode = 'ok';
    await f.su('DELETE FROM rate_limit_counters');
  });

  it('lists the tools by role: propose_change for Contributors only (AC2.11.3)', async () => {
    expect(await toolNames(reader.token)).toEqual([
      'ask',
      'get_item',
      'get_item_links',
      'search_knowledge',
    ]);
    expect(await toolNames(contributor.token)).toEqual([
      'ask',
      'get_item',
      'get_item_links',
      'propose_change',
      'search_knowledge',
    ]);
  });

  it("refuses a Reader's propose_change and stores nothing (AC2.11.2, AC2.11.3)", async () => {
    const before = await proposals();
    const r = await call(reader.token, 'propose_change', {
      kind: 'change',
      itemId: rule.itemId,
      baseVersionId: rule.versionId,
      reason: 'r',
      changes: { content: 'x' },
      idempotencyKey: randomUUID(),
    });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('not found');
    expect(await proposals()).toBe(before);
  });

  it("a Contributor's proposal is pending, from an AI agent, and changes nothing yet (AC2.11.1, AC2.11.2)", async () => {
    const item = await insertApprovedItem(f.t, f.s.acme, {
      title: 'Leave rule',
      content: 'Book leave two weeks ahead.',
    });
    const r = await call(contributor.token, 'propose_change', {
      kind: 'change',
      itemId: item.itemId,
      baseVersionId: item.versionId,
      reason: 'Policy update',
      changes: { content: 'Book leave three weeks ahead.' },
      idempotencyKey: randomUUID(),
    });
    expect(r.isError, r.text).toBe(false);
    expect(r.json).toMatchObject({ status: 'open', origin: 'ai-agent' });
    // The owner's item page lists it with the account's name (existing U6 behaviour, BR3.1).
    const page = await f.call({ url: `/v1/items/${item.itemId}`, cookie: admin });
    expect(page.statusCode, page.body).toBe(200);
    expect(page.json().openProposals).toEqual([
      expect.objectContaining({
        proposalId: r.json.proposalId,
        origin: 'ai-agent',
        status: 'open',
        proposer: {
          kind: 'service-account',
          id: contributor.serviceAccountId,
          name: contributor.name,
        },
      }),
    ]);
    const read = await call(reader.token, 'get_item', { itemId: item.itemId });
    expect(read.json).toMatchObject({
      content: 'Book leave two weeks ahead.',
      pendingProposals: [expect.objectContaining({ status: 'not yet approved' })],
    });
  });

  it('reads the approved rule with owner and source within 5 s; pending changes are flagged (AC4.1.1, AC4.1.2)', async () => {
    const started = performance.now();
    const found = await call(reader.token, 'search_knowledge', { query: 'refund' });
    expect(performance.now() - started).toBeLessThan(5000);
    expect(found.isError, found.text).toBe(false);
    expect(found.json.results).toEqual([
      expect.objectContaining({
        itemId: rule.itemId,
        status: 'approved',
        owners: [expect.objectContaining({ kind: 'group', name: 'Owners' })],
        sources: [expect.objectContaining({ title: 'Fixture' })],
        pendingChange: false,
      }),
    ]);
    const item = await call(reader.token, 'get_item', { itemId: rule.itemId });
    expect(item.json).toMatchObject({
      itemId: rule.itemId,
      content: 'Refunds are paid within 30 days.',
      owners: [expect.objectContaining({ kind: 'group' })],
      sources: [expect.objectContaining({ title: 'Fixture' })],
    });
  });

  it('an item the agent may not read is not-found, never hidden (AC4.1.3)', async () => {
    const other = await insertApprovedItem(f.t, f.s.globex, { title: 'Globex refund secret' });
    const item = await call(reader.token, 'get_item', { itemId: other.itemId });
    expect(item.isError).toBe(true);
    expect(item.json).toMatchObject({ code: 'not-found' });
    const found = await call(reader.token, 'search_knowledge', { query: 'secret' });
    expect(found.json.results).toEqual([]);
  });

  it('ask returns a cited answer with owners, sources, freshness and the pending flag (BR2.1)', async () => {
    const r = await call(reader.token, 'ask', { question: 'refunds' });
    expect(r.isError, r.text).toBe(false);
    expect(r.json).toMatchObject({
      status: 'answered',
      answer: 'Refunds are paid within 30 days.',
      citations: [
        {
          itemId: rule.itemId,
          title: 'Refund rule',
          owners: [expect.objectContaining({ kind: 'group', name: 'Owners' })],
          sources: [expect.objectContaining({ title: 'Fixture' })],
          freshness: 'fresh',
          pendingChange: false,
          url: expect.stringContaining(`/#/items/${rule.itemId}`),
        },
      ],
    });
  });

  it('ask relays unavailable with search results when the model fails, not isError (NFR10.1)', async () => {
    stub.mode = '500';
    const r = await call(reader.token, 'ask', { question: 'refund' });
    expect(r.isError, r.text).toBe(false);
    expect(r.json.status).toBe('unavailable');
    expect(r.json.results).toEqual([expect.objectContaining({ itemId: rule.itemId })]);
  });

  it('ask with no match carries no gap offer', async () => {
    const r = await call(reader.token, 'ask', { question: 'zeppelinology' });
    expect(r.isError, r.text).toBe(false);
    expect(r.json.status).toBe('no-match');
    expect(r.json).not.toHaveProperty('gapOffer');
  });

  it('ask validates the question (1 to 2,000 characters)', async () => {
    const r = await call(reader.token, 'ask', { question: 'x'.repeat(2001) });
    expect(r.isError).toBe(true);
  });

  it("ask shares the organisation's 60 answers a minute and returns rate-limited with retryAfter", async () => {
    for (let i = 0; i < LIMITS.askAnswer.max; i++)
      await hitLimit(f.db, LIMITS.askAnswer, f.s.acme.organisationId);
    const r = await call(reader.token, 'ask', { question: 'refund' });
    expect(r.isError).toBe(true);
    expect(r.json).toMatchObject({ code: 'rate-limited', retryAfter: expect.any(Number) });
    // Search is not counted in the answer limit.
    expect((await call(reader.token, 'search_knowledge', { query: 'refund' })).isError).toBe(false);
  });

  it('the 301st read call in a minute for one agent is rate-limited; another agent is not', async () => {
    for (let i = 0; i < LIMITS.mcpRead.max; i++)
      await hitLimit(f.db, LIMITS.mcpRead, reader.serviceAccountId);
    const r = await call(reader.token, 'get_item', { itemId: rule.itemId });
    expect(r.isError).toBe(true);
    expect(r.json).toMatchObject({ code: 'rate-limited', retryAfter: expect.any(Number) });
    expect((await call(contributor.token, 'get_item', { itemId: rule.itemId })).isError).toBe(
      false,
    );
  });

  it('a read held past the deadline is dependency-unavailable (PD3, RD3)', async () => {
    const lock = await f.t.pool('superuser').connect();
    try {
      await lock.query('BEGIN');
      await lock.query('LOCK TABLE item_versions IN ACCESS EXCLUSIVE MODE');
      const r = await statementTimeoutMs.run(200, () =>
        call(reader.token, 'get_item', { itemId: rule.itemId }),
      );
      expect(r.isError).toBe(true);
      expect(r.json).toMatchObject({ code: 'dependency-unavailable' });
      expect(toolLines().at(-1)).toMatchObject({
        tool: 'get_item',
        outcome: 'dependency-unavailable',
      });
    } finally {
      await lock.query('ROLLBACK');
      lock.release();
    }
  });

  it('an unexpected error is internal, logged with its class only (RD3)', async () => {
    await f.su('ALTER TABLE item_search RENAME TO item_search_u15_away');
    try {
      const r = await call(reader.token, 'search_knowledge', { query: 'refund' });
      expect(r.isError).toBe(true);
      expect(r.json).toMatchObject({ code: 'internal' });
    } finally {
      await f.su('ALTER TABLE item_search_u15_away RENAME TO item_search');
    }
    const line = toolLines().at(-1)!;
    expect(line).toMatchObject({ tool: 'search_knowledge', outcome: 'internal' });
    expect(typeof line.error).toBe('string');
    expect(JSON.stringify(line)).not.toContain('item_search');
  });

  it('writes one mcp_tool line per call, with no question, search words or item text (SD7)', async () => {
    const before = toolLines().length;
    await call(reader.token, 'search_knowledge', { query: 'quasarwords' });
    await call(reader.token, 'get_item', { itemId: rule.itemId });
    await call(reader.token, 'ask', { question: 'what about nebulaquestion refunds' });
    const lines = toolLines().slice(before);
    expect(lines).toEqual([
      expect.objectContaining({ tool: 'search_knowledge', outcome: 'ok' }),
      expect.objectContaining({ tool: 'get_item', outcome: 'ok' }),
      expect.objectContaining({ tool: 'ask', outcome: 'ok' }),
    ]);
    for (const l of lines)
      expect(l).toMatchObject({
        serviceAccountId: reader.serviceAccountId,
        organisationId: f.s.acme.organisationId,
        durationMs: expect.any(Number),
      });
    const all = f.logs.join('\n');
    for (const words of ['quasarwords', 'nebulaquestion', 'Refunds are paid within 30 days'])
      expect(all).not.toContain(words);
  });

  it('bounds the outcome label of mcp_tool_duration_seconds (OD1)', async () => {
    // A stale base version is a C1 code outside the bounded set.
    await call(contributor.token, 'propose_change', {
      kind: 'change',
      itemId: rule.itemId,
      baseVersionId: randomUUID(),
      reason: 'r',
      changes: { content: 'y' },
      idempotencyKey: randomUUID(),
    });
    const allowed = [
      'ok',
      'rate-limited',
      'forbidden',
      'not-found',
      'validation-failed',
      'dependency-unavailable',
      'internal',
      'other',
    ];
    const values = (await f.metrics.mcpToolDuration.get()).values;
    const outcomes = new Set(values.map((v) => String(v.labels.outcome)));
    expect(outcomes.size).toBeGreaterThan(1);
    for (const o of outcomes) expect(allowed).toContain(o);
  });
});
