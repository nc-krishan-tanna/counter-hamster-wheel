import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parseKeyring } from '../../src/ai-gateway/seal.ts';
import { insertApprovedItem, insertLink, type ItemFixture } from '../../../test/fixtures.ts';
import { startStubProvider, type StubProvider } from '../../../test/stub-model-provider.ts';
import { u2Api, type U2Api } from '../http/u2-harness.ts';

/**
 * C1 `POST /sandboxes`, `POST /sandboxes/{sandboxId}/scenarios`, `POST /sandboxes/{sandboxId}/draft`
 * (plan Steps 21 to 23; NFR5.1 to NFR5.3, NFR5.6; AC3.8.1, AC3.8.3, AC3.9.1).
 */
describe('simulation routes', () => {
  let f: U2Api;
  let stub: StubProvider;
  let contributor: string;
  let admin: string;
  let globexAdmin: string;
  let reader: string;
  let rule: ItemFixture;
  let linked: ItemFixture;

  beforeAll(async () => {
    stub = await startStubProvider();
    // The connection test gets `{ ok: true }`, a contradiction check none, a scenario a walkthrough.
    stub.respond = (prompt) =>
      prompt.includes('"scenario"')
        ? { walkthrough: 'Steps.', citations: [] }
        : prompt.includes('<<DATA')
          ? { contradictions: [] }
          : { ok: true };
    f = await u2Api({
      ai: {
        keyring: parseKeyring(`1:${randomBytes(32).toString('base64')}`),
        providerBaseURL: { anthropic: `${stub.url}/v1` },
      },
    });
    admin = await f.ownerCookie('acme');
    globexAdmin = await f.ownerCookie('globex');
    contributor = await f.signIn('acme', f.s.acme.contributorEmail, f.s.acme.contributorPassword);
    const created = await f.call({
      method: 'POST',
      url: '/v1/service-accounts',
      cookie: admin,
      body: { name: 'Reader bot', role: 'Reader' },
    });
    reader = created.json().token as string;
    const saved = await f.call({
      method: 'PUT',
      url: '/v1/settings/ai-model',
      cookie: admin,
      body: {
        main: {
          connection: 'provider',
          provider: 'anthropic',
          model: 'acme-model',
          key: 'test-key-not-real-u17',
        },
      },
    });
    expect(saved.statusCode, saved.body).toBe(200);
    rule = await insertApprovedItem(f.t, f.s.acme, { title: 'Refund rule' });
    linked = await insertApprovedItem(f.t, f.s.acme, { title: 'Refund process' });
    await insertLink(f.t, f.s.acme, rule, linked);
  });
  afterAll(async () => {
    await f.close();
    await stub.close();
  });
  beforeEach(async () => {
    await f.su('DELETE FROM rate_limit_counters');
    await f.su('DELETE FROM sandbox_sessions');
    await f.su(`DELETE FROM proposals WHERE status = 'open'`);
  });

  const change = (over: Record<string, unknown> = {}) => ({
    action: 'update',
    itemId: rule.itemId,
    typeKey: 'glossary-term',
    title: 'Refund rule',
    content: 'Refunds within 30 days.',
    ...over,
  });
  type As = { cookie?: string; token?: string };
  const make = (body: unknown, as: As = { cookie: contributor }) =>
    f.call({ method: 'POST', url: '/v1/sandboxes', body, ...as });
  const scenario = (id: string, body: unknown, as: As = { cookie: contributor }, org?: 'globex') =>
    f.call({
      method: 'POST',
      url: `/v1/sandboxes/${id}/scenarios`,
      body,
      ...(org ? { org } : {}),
      ...as,
    });
  const draft = (
    id: string,
    body: unknown,
    as: As = { cookie: contributor },
    key: string | undefined = randomUUID(),
    org?: 'globex',
  ) =>
    f.call({
      method: 'POST',
      url: `/v1/sandboxes/${id}/draft`,
      body,
      ...(key ? { headers: { 'idempotency-key': key } } : {}),
      ...(org ? { org } : {}),
      ...as,
    });
  const aSandbox = async () => (await make({ changes: [change()] })).json().sandboxId as string;
  const run = { processItemId: undefined as unknown as string, prompt: 'A customer asks.' };

  it('AC3.8.1: returns the C1 SandboxSession with its assessment to a Contributor', async () => {
    const res = await make({ changes: [change()] });
    expect(res.statusCode, res.body).toBe(201);
    const s = res.json();
    expect(s).toMatchObject({
      actorRole: 'contributor',
      assessment: { status: 'complete', directlyAffected: [linked.itemId] },
      changes: [{ action: 'update', itemId: rule.itemId, baseVersionId: rule.versionId }],
    });
    expect(s.sandboxId).toMatch(/^[0-9a-f-]{36}$/);
    expect(Date.parse(s.expiresAt) - Date.parse(s.createdAt)).toBe(24 * 3_600_000);
    expect(s).not.toHaveProperty('organisationId');
  });

  it('NFR5.1: a Reader gets 403 on all three routes', async () => {
    const asReader = { token: reader };
    expect((await make({ changes: [change()] }, asReader)).statusCode).toBe(403);
    const id = await aSandbox();
    expect((await scenario(id, { ...run, processItemId: rule.itemId }, asReader)).statusCode).toBe(
      403,
    );
    expect((await draft(id, { reason: 'Because' }, asReader)).statusCode).toBe(403);
  });

  it('NFR5.2: another person and another organisation get 404 for a sandbox, never 403', async () => {
    const id = await aSandbox();
    const body = { ...run, processItemId: rule.itemId };
    for (const res of [
      await scenario(id, body, { cookie: admin }),
      await draft(id, { reason: 'Because' }, { cookie: admin }),
      await scenario(id, body, { cookie: globexAdmin }, 'globex'),
      await draft(id, { reason: 'Because' }, { cookie: globexAdmin }, randomUUID(), 'globex'),
    ]) {
      expect(res.statusCode).toBe(404);
      expect(res.json().code).toBe('not-found');
    }
    expect((await scenario(randomUUID(), body)).statusCode).toBe(404);
    expect((await scenario('not-an-id', body)).statusCode).toBe(404);
  });

  it('NFR5.6: refuses more than 20 changes, a long title or content, and two changes to one item with 422', async () => {
    const many = await make({ changes: Array.from({ length: 21 }, () => change()) });
    expect(many.statusCode).toBe(422);
    const title = await make({ changes: [change({ title: 't'.repeat(201) })] });
    expect(title.statusCode).toBe(422);
    expect(title.json().errors[0].field).toMatch(/title/);
    const content = await make({ changes: [change({ content: 'c'.repeat(20_001) })] });
    expect(content.statusCode).toBe(422);
    const twice = await make({ changes: [change(), change({ content: 'Another' })] });
    expect(twice.statusCode).toBe(422);
    expect(twice.json().errors).toEqual([expect.objectContaining({ field: 'changes.1.itemId' })]);
    expect((await make({ changes: [] })).statusCode).toBe(422);
  });

  it('NFR5.6: refuses a body over 256 KB with 413', async () => {
    const res = await make({
      changes: Array.from({ length: 14 }, () => change({ content: 'c'.repeat(20_000) })),
    });
    expect(res.statusCode).toBe(413);
    expect(res.json().code).toBe('payload-too-large');
  });

  it('NFR5.6: a scenario prompt that is empty, blank or over 2,000 characters gives 422', async () => {
    const id = await aSandbox();
    for (const prompt of ['', '   ', 'p'.repeat(2_001)]) {
      const res = await scenario(id, { processItemId: rule.itemId, prompt });
      expect(res.statusCode, prompt.slice(0, 5)).toBe(422);
      expect(res.json().errors[0].field).toBe('prompt');
    }
    expect((await scenario(id, { processItemId: randomUUID(), prompt: 'ok' })).statusCode).toBe(
      422,
    );
  });

  it('AC3.9.1: runs a scenario and returns the C1 ScenarioRun', async () => {
    const id = await aSandbox();
    const res = await scenario(id, { processItemId: rule.itemId, prompt: 'A customer asks.' });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      sandboxId: id,
      processItemId: rule.itemId,
      prompt: 'A customer asks.',
      status: 'complete',
      walkthrough: 'Steps.',
      citations: [],
      citationsDropped: 0,
    });
  });

  it('AC3.9.3: with the model failing a scenario is a 200 with status unavailable', async () => {
    const id = await aSandbox();
    stub.mode = '500';
    try {
      const res = await scenario(id, { processItemId: rule.itemId, prompt: 'A customer asks.' });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ status: 'unavailable', citations: [] });
      expect(res.json()).not.toHaveProperty('walkthrough');
    } finally {
      stub.mode = 'ok';
    }
  });

  it('AC3.8.3: turns the sandbox into proposals with the assessment; a repeat returns them without it; a missing key or reason is 422', async () => {
    const id = await aSandbox();
    // An empty key means no header is sent.
    expect((await draft(id, { reason: 'Because' }, undefined, '')).statusCode).toBe(422);
    expect((await draft(id, {})).statusCode).toBe(422);
    expect((await draft(id, { reason: '   ' })).statusCode).toBe(422);
    const key = randomUUID();
    const res = await draft(id, { reason: 'Because' }, { cookie: contributor }, key);
    expect(res.statusCode, res.body).toBe(201);
    const out = res.json();
    expect(out.proposals).toHaveLength(1);
    expect(out.proposals[0]).toMatchObject({
      kind: 'change',
      itemId: rule.itemId,
      baseVersionId: rule.versionId,
      status: 'open',
      reason: 'Because',
      proposer: { id: f.s.acme.contributorId },
    });
    expect(out.assessment).toMatchObject({ status: 'complete', directlyAffected: [linked.itemId] });
    const again = await draft(id, { reason: 'Because' }, { cookie: contributor }, key);
    expect(again.statusCode).toBe(201);
    expect(again.json().proposals[0].proposalId).toBe(out.proposals[0].proposalId);
    expect(again.json()).not.toHaveProperty('assessment');
    const clash = await draft(id, { reason: 'Other' }, { cookie: contributor }, key);
    expect(clash.statusCode).toBe(409);
    expect(clash.json().code).toBe('conflict');
    // The proposal is in the proposals list.
    const list = await f.call({ url: '/v1/proposals?status=open', cookie: contributor });
    expect(list.json().proposals.map((p: { proposalId: string }) => p.proposalId)).toContain(
      out.proposals[0].proposalId,
    );
  });

  it('NFR5.3: the 31st sandbox in a minute shares the preview limit and gets 429 with Retry-After', async () => {
    // Fixed one-minute windows: start well inside one, so all calls fall in it.
    const into = Date.now() % 60_000;
    if (into > 40_000) await new Promise((r) => setTimeout(r, 60_000 - into + 100));
    const small = { changes: [change({ content: undefined })] };
    for (let i = 0; i < 15; i += 1) {
      expect(
        (await f.call({ method: 'POST', url: '/v1/assessments', cookie: contributor, body: small }))
          .statusCode,
      ).toBe(200);
      expect((await make(small)).statusCode).toBe(201);
    }
    const refused = await make(small);
    expect(refused.statusCode).toBe(429);
    expect(refused.json().code).toBe('rate-limited');
    expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
    const preview = await f.call({
      method: 'POST',
      url: '/v1/assessments',
      cookie: contributor,
      body: small,
    });
    expect(preview.statusCode).toBe(429);
    // Another organisation has its own count.
    const other = await f.call({
      method: 'POST',
      url: '/v1/sandboxes',
      org: 'globex',
      cookie: globexAdmin,
      body: small,
    });
    // Acme's item is unknown to Globex: refused as invalid, not as rate limited.
    expect(other.statusCode).toBe(422);
  }, 120_000);

  it('NFR5.3: the 11th scenario in a minute gets 429 with Retry-After', async () => {
    const id = await aSandbox();
    const into = Date.now() % 60_000;
    if (into > 40_000) await new Promise((r) => setTimeout(r, 60_000 - into + 100));
    const body = { processItemId: rule.itemId, prompt: 'A customer asks.' };
    for (let i = 0; i < 10; i += 1) expect((await scenario(id, body)).statusCode).toBe(200);
    const refused = await scenario(id, body);
    expect(refused.statusCode).toBe(429);
    expect(refused.json().code).toBe('rate-limited');
    expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
  }, 120_000);
});
