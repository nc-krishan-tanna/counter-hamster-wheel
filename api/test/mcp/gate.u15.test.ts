import { randomBytes, randomUUID } from 'node:crypto';
import { defaultKeyHasher } from '@better-auth/api-key';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ensureExtractionAccount } from '../extraction/setup.ts';
import { SYSTEM_TOKENS, u2Api, type U2Api, type U2Call } from '../http/u2-harness.ts';

/**
 * U15 SD2 (NFR5.2 to NFR5.4, NFR5.11, NFR13.3; BR1.3): only agent-purpose service-account keys
 * reach the MCP server; every other caller gets an HTTP problem before any MCP message is read.
 */
describe('U15 /mcp gate', () => {
  let f: U2Api;
  let extractionToken: string;

  const LIST = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} };
  const mcp = (o: Omit<U2Call, 'url' | 'method'>) =>
    f.call({
      method: 'POST',
      url: '/mcp',
      body: LIST,
      ...o,
      headers: {
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
        ...o.headers,
      },
    });
  const refusals = async () =>
    Object.fromEntries(
      (await f.metrics.registry.getSingleMetric('mcp_refused_total')!.get()).values.map((v) => [
        v.labels.reason,
        v.value,
      ]),
    );
  const refusedLines = () =>
    f.logs
      .map((l) => JSON.parse(l) as Record<string, unknown>)
      .filter((l) => l.event === 'mcp_refused');

  beforeAll(async () => {
    f = await u2Api();
    // The extraction account, with a working key, as if one had leaked (BR1.3).
    const extraction = await ensureExtractionAccount(f.su, f.s.acme.organisationId);
    extractionToken = `ce_${randomBytes(24).toString('base64url')}`;
    const { rows } = await f.su(
      'SELECT api_key_id FROM service_accounts WHERE service_account_id = $1',
      [extraction.id],
    );
    await f.su('UPDATE apikey SET key = $2, enabled = true WHERE id = $1', [
      rows[0]!.api_key_id,
      await defaultKeyHasher(extractionToken),
    ]);
  });
  afterAll(() => f?.close());

  it('lets an agent key in (200)', async () => {
    const res = await mcp({ token: f.s.acme.agent.token });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().result.tools.length).toBeGreaterThan(0);
  });

  it('refuses no key, an unknown key and a revoked key with 401', async () => {
    const admin = await f.ownerCookie('acme');
    const made = await f.call({
      method: 'POST',
      url: '/v1/service-accounts',
      cookie: admin,
      body: { name: `revoked ${randomUUID().slice(0, 8)}`, role: 'Reader' },
    });
    expect(made.statusCode, made.body).toBe(201);
    const { serviceAccountId, token } = made.json() as { serviceAccountId: string; token: string };
    expect((await mcp({ token })).statusCode).toBe(200);
    const revoked = await f.call({
      method: 'DELETE',
      url: `/v1/service-accounts/${serviceAccountId}`,
      cookie: admin,
    });
    expect(revoked.statusCode).toBe(204);

    for (const res of [
      await mcp({}),
      await mcp({ token: 'ce_not_a_real_key' }),
      await mcp({ token }),
    ]) {
      expect(res.statusCode).toBe(401);
      expect(res.json()).toMatchObject({ code: 'unauthenticated' });
    }
  });

  it("refuses a person's session with 401, counted and logged without any credential", async () => {
    const before = (await refusals()).unauthenticated ?? 0;
    const cookie = await f.ownerCookie('acme');
    const res = await mcp({ cookie });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toMatchObject({ code: 'unauthenticated' });
    expect((await refusals()).unauthenticated).toBe(before + 1);
    expect(refusedLines().at(-1)).toMatchObject({
      reason: 'unauthenticated',
      organisationId: f.s.acme.organisationId,
    });
    expect(f.logs.join('\n')).not.toContain(cookie.split('=')[1]!);
  });

  it('refuses the extraction account and the worker system token with 403 not-agent', async () => {
    const before = (await refusals())['not-agent'] ?? 0;
    const extraction = await mcp({ token: extractionToken });
    expect(extraction.statusCode).toBe(403);
    expect(extraction.json()).toMatchObject({ code: 'forbidden' });
    const worker = await mcp({
      host: 'api',
      token: SYSTEM_TOKENS.worker,
      headers: { 'x-organisation-id': f.s.acme.organisationId },
    });
    expect(worker.statusCode).toBe(403);
    expect(worker.json()).toMatchObject({ code: 'forbidden' });
    expect((await refusals())['not-agent']).toBe(before + 2);
    const lines = refusedLines().slice(-2);
    expect(lines).toEqual([
      expect.objectContaining({ reason: 'not-agent' }),
      expect.objectContaining({ reason: 'not-agent' }),
    ]);
    const all = f.logs.join('\n');
    expect(all).not.toContain(extractionToken);
    expect(all).not.toContain(SYSTEM_TOKENS.worker);
  });

  it("answers 404 for a key used at another organisation's address", async () => {
    const res = await mcp({ org: 'globex', token: f.s.acme.agent.token });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ code: 'not-found' });
  });

  it('answers 403 organisation-suspended for a suspended organisation', async () => {
    await f.su(`UPDATE organisations SET status = 'suspended' WHERE organisation_id = $1`, [
      f.s.globex.organisationId,
    ]);
    try {
      const res = await mcp({ org: 'globex', token: f.s.globex.agent.token });
      expect(res.statusCode).toBe(403);
      expect(res.json()).toMatchObject({ code: 'organisation-suspended' });
    } finally {
      await f.su(`UPDATE organisations SET status = 'active' WHERE organisation_id = $1`, [
        f.s.globex.organisationId,
      ]);
    }
  });

  it('refuses a body over 1 MB with 413', async () => {
    const res = await mcp({
      token: f.s.acme.agent.token,
      body: { ...LIST, params: { padding: 'x'.repeat(1_100_000) } },
    });
    expect(res.statusCode).toBe(413);
    expect(res.json()).toMatchObject({ code: 'payload-too-large' });
  });
});
