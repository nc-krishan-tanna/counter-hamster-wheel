import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parseKeyring } from '../../src/ai-gateway/seal.ts';
import { startStubProvider, type StubProvider } from '../../../test/stub-model-provider.ts';
import { SYSTEM_TOKENS, u2Api, type U2Api } from '../http/u2-harness.ts';

/**
 * NFR14.2, NFR14.3: every U4 route and table acts as organisation B (Globex) on organisation A's
 * (Acme) model settings and key, and gets nothing back, changes nothing and reaches nothing.
 */
describe('U4 organisations kept apart', () => {
  let f: U2Api;
  let stub: StubProvider;
  let globex: string;
  let before: unknown;
  const KEY = `test-key-not-real-${randomBytes(6).toString('hex')}`;

  beforeAll(async () => {
    stub = await startStubProvider();
    f = await u2Api({
      ai: {
        keyring: parseKeyring(`1:${randomBytes(32).toString('base64')}`),
        providerBaseURL: { anthropic: `${stub.url}/v1` },
      },
    });
    globex = await f.ownerCookie('globex');
    const saved = await f.call({
      method: 'PUT',
      url: '/v1/settings/ai-model',
      cookie: await f.ownerCookie('acme'),
      body: {
        main: { connection: 'provider', provider: 'anthropic', model: 'acme-model', key: KEY },
      },
    });
    expect(saved.statusCode).toBe(200);
  });
  beforeEach(async () => {
    stub.requests.length = 0;
    before = await snapshot();
  });
  afterAll(async () => {
    await f.close();
    await stub.close();
  });

  const snapshot = async () =>
    (
      await f.su(
        `SELECT (SELECT row_to_json(c)::text FROM ai_model_configs c WHERE organisation_id = $1) AS config,
                (SELECT string_agg(id::text || needs_reentry, ',') FROM ai_provider_credentials WHERE organisation_id = $1) AS keys`,
        [f.s.acme.organisationId],
      )
    ).rows[0];
  const unchanged = async () => {
    expect(await snapshot()).toEqual(before);
    // Acme's model was never reached and its key never sent.
    expect(stub.requests.filter((r) => r.body.model === 'acme-model')).toEqual([]);
  };
  const asGlobex = (method: string, url: string, body?: unknown) =>
    f.call({
      method: method as 'GET',
      url,
      org: 'globex',
      cookie: globex,
      ...(body !== undefined ? { body } : {}),
    });

  it('isolation: GET /v1/settings/ai-model', async () => {
    const res = await asGlobex('GET', '/v1/settings/ai-model');
    expect(res.json()).toMatchObject({ configured: false });
    expect(res.body).not.toContain('acme-model');
    await unchanged();
  });
  it('isolation: PUT /v1/settings/ai-model', async () => {
    const res = await asGlobex('PUT', '/v1/settings/ai-model', {
      main: {
        connection: 'provider',
        provider: 'anthropic',
        model: 'globex-model',
        key: 'test-key-not-real-g',
      },
    });
    expect(res.statusCode).toBe(200);
    await unchanged();
    await f.su('DELETE FROM ai_model_configs WHERE organisation_id = $1', [
      f.s.globex.organisationId,
    ]);
    await f.su('DELETE FROM ai_provider_credentials WHERE organisation_id = $1', [
      f.s.globex.organisationId,
    ]);
  });
  it('isolation: DELETE /v1/settings/ai-model', async () => {
    expect((await asGlobex('DELETE', '/v1/settings/ai-model')).statusCode).toBe(204);
    await unchanged();
  });
  it('isolation: POST /v1/settings/ai-model/test', async () => {
    expect((await asGlobex('POST', '/v1/settings/ai-model/test')).statusCode).toBe(404);
    await unchanged();
  });
  it('isolation: POST /internal/ai/complete', async () => {
    const res = await f.call({
      method: 'POST',
      url: '/internal/ai/complete',
      host: 'api:3000',
      token: SYSTEM_TOKENS.worker,
      headers: { 'x-organisation-id': f.s.globex.organisationId },
      body: { task: 'extract', prompt: 'p' },
    });
    expect(res.json()).toEqual({ status: 'unavailable', reason: 'not-configured' });
    expect(stub.requests).toHaveLength(0);
    await unchanged();
  });
  const tableHidden = async (table: string) => {
    const client = await f.t.pool('ce_api').connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.organisation_id', $1, true)", [
        f.s.globex.organisationId,
      ]);
      expect((await client.query(`SELECT 1 FROM ${table}`)).rows).toEqual([]);
      expect(
        (await client.query(`UPDATE ${table} SET organisation_id = organisation_id`)).rowCount,
      ).toBe(0);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
    await unchanged();
  };
  it('isolation: table ai_model_configs', () => tableHidden('ai_model_configs'));
  it('isolation: table ai_provider_credentials', () => tableHidden('ai_provider_credentials'));
});
