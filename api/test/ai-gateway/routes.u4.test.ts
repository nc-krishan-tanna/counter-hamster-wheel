import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parseKeyring } from '../../src/ai-gateway/seal.ts';
import { installConfig } from '../../src/config.ts';
import { startStubProvider, type StubProvider } from '../../../test/stub-model-provider.ts';
import { SYSTEM_TOKENS, u2Api, type U2Api } from '../http/u2-harness.ts';

const KEY = `test-key-not-real-${randomBytes(6).toString('hex')}`;

/** C1 `/settings/ai-model` and the internal model route (NFR5.3, NFR14.3, AC6.6.3, FD Q1). */
describe('AI gateway routes', () => {
  let f: U2Api;
  let stub: StubProvider;
  let admin: string;
  let contributor: string;
  let globexAdmin: string;
  const bodies: string[] = [];

  beforeAll(async () => {
    stub = await startStubProvider();
    f = await u2Api({
      ai: {
        keyring: parseKeyring(`1:${randomBytes(32).toString('base64')}`),
        providerBaseURL: { anthropic: `${stub.url}/v1` },
        resolve: async () => ['10.0.0.5'],
      },
    });
    admin = await f.ownerCookie('acme');
    contributor = await f.signIn('acme', f.s.acme.contributorEmail, f.s.acme.contributorPassword);
    globexAdmin = await f.ownerCookie('globex');
  });
  afterAll(async () => {
    // AC6.6.3: no response of this file ever carried the key.
    expect(bodies.join('\n')).not.toContain(KEY);
    await f.close();
    await stub.close();
  });
  beforeEach(async () => {
    stub.mode = 'ok';
    stub.reply = { ok: true };
    stub.requests.length = 0;
    await f.su('DELETE FROM ai_model_configs');
    await f.su('DELETE FROM ai_provider_credentials');
    await f.su('DELETE FROM rate_limit_counters');
  });

  const call = async (o: Parameters<U2Api['call']>[0]) => {
    const res = await f.call(o);
    bodies.push(res.body);
    return res;
  };
  const anthropic = {
    main: { connection: 'provider', provider: 'anthropic', model: 'claude-main', key: KEY },
  };
  const save = (cookie = admin, body: unknown = anthropic) =>
    call({ method: 'PUT', url: '/v1/settings/ai-model', cookie, body });
  const internal = (body: unknown, o: { token?: string; org?: string; host?: string } = {}) =>
    call({
      method: 'POST',
      url: '/internal/ai/complete',
      host: o.host ?? 'api:3000',
      ...(o.token === '' ? {} : { token: o.token ?? SYSTEM_TOKENS.worker }),
      headers: { 'x-organisation-id': o.org ?? f.s.acme.organisationId },
      body,
    });

  it('reads "not configured" with no key fields before anything is saved', async () => {
    const res = await call({ url: '/v1/settings/ai-model', cookie: admin });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ configured: false });
    expect(res.body).not.toMatch(/key/i);
  });

  it('PUT saves, tests and answers with the view, never the key; GET reads it back', async () => {
    const res = await save();
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      configured: true,
      status: 'passing',
      main: { provider: 'anthropic', keyStatus: { set: true, needsReentry: false } },
    });
    const read = await call({ url: '/v1/settings/ai-model', cookie: admin });
    expect(read.json()).toMatchObject({ configured: true, status: 'passing' });
  });

  it('PUT answers 422 on invalid input, naming the field and reason', async () => {
    const missing = await save(admin, {});
    expect(missing.statusCode).toBe(422);
    const hosted = await save(admin, {
      main: { connection: 'openai-compatible', endpoint: 'https://models.example/v1', model: 'm' },
    });
    expect(hosted.statusCode).toBe(422);
    expect(hosted.json().errors).toContainEqual(
      expect.objectContaining({ field: 'main.endpoint', code: 'address-not-allowed' }),
    );
    const provider = await save(admin, {
      main: { connection: 'provider', provider: 'acme-ai', model: 'm', key: KEY },
    });
    expect(provider.statusCode).toBe(422);
  });

  it('DELETE removes the settings (204), then GET reads not configured', async () => {
    await save();
    expect(
      (await call({ method: 'DELETE', url: '/v1/settings/ai-model', cookie: admin })).statusCode,
    ).toBe(204);
    expect((await call({ url: '/v1/settings/ai-model', cookie: admin })).json()).toMatchObject({
      configured: false,
    });
  });

  it('POST /test reruns the test, and the eleventh in a window gets 429 with Retry-After', async () => {
    await save(); // one
    for (let i = 0; i < 9; i += 1)
      expect(
        (await call({ method: 'POST', url: '/v1/settings/ai-model/test', cookie: admin }))
          .statusCode,
      ).toBe(200);
    const refused = await call({
      method: 'POST',
      url: '/v1/settings/ai-model/test',
      cookie: admin,
    });
    expect(refused.statusCode).toBe(429);
    expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
  });

  it.each([
    ['GET', '/v1/settings/ai-model'],
    ['PUT', '/v1/settings/ai-model'],
    ['DELETE', '/v1/settings/ai-model'],
    ['POST', '/v1/settings/ai-model/test'],
  ])(
    '%s %s needs an Admin: 403 for a Contributor, 404 for another organisation',
    async (method, url) => {
      const body = method === 'PUT' ? anthropic : undefined;
      const asContributor = await call({ method: method as 'GET', url, cookie: contributor, body });
      expect(asContributor.statusCode).toBe(403);
      const asGlobex = await call({ method: method as 'GET', url, cookie: globexAdmin, body });
      expect(asGlobex.statusCode).toBe(404);
    },
  );

  it('the internal route answers 404 on a public address and 401 without the worker credential', async () => {
    const input = { task: 'extract', prompt: 'p' };
    expect((await internal(input, { host: 'acme.localhost' })).statusCode).toBe(404);
    expect((await internal(input, { token: '' })).statusCode).toBe(401);
    expect((await internal(input, { token: 'not-the-worker-token' })).statusCode).toBe(401);
  });

  it('the internal route runs C5 for X-Organisation-Id only', async () => {
    await save();
    stub.requests.length = 0;
    stub.reply = { answer: 'from acme settings' };
    const ok = await internal({
      task: 'extract',
      prompt: 'p',
      outputJsonSchema: {
        type: 'object',
        properties: { answer: { type: 'string' } },
        required: ['answer'],
      },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ status: 'ok', output: { answer: 'from acme settings' } });
    const globex = await internal(
      { task: 'extract', prompt: 'p' },
      { org: f.s.globex.organisationId },
    );
    expect(globex.json()).toEqual({ status: 'unavailable', reason: 'not-configured' });
    expect(stub.requests).toHaveLength(1);
  });

  it('the internal route refuses a schema over 64 KB, a non-object schema or a bad task (422)', async () => {
    const big = {
      type: 'object',
      properties: Object.fromEntries(
        Array.from({ length: 3000 }, (_, i) => [
          `field_${i}`,
          { type: 'string', description: 'x'.repeat(20) },
        ]),
      ),
    };
    expect(
      (await internal({ task: 'extract', prompt: 'p', outputJsonSchema: big })).statusCode,
    ).toBe(422);
    expect(
      (await internal({ task: 'extract', prompt: 'p', outputJsonSchema: { type: 'array' } }))
        .statusCode,
    ).toBe(422);
    expect((await internal({ task: 'dance', prompt: 'p' })).statusCode).toBe(422);
    expect((await internal({ task: 'extract' })).statusCode).toBe(422);
  });

  it('api refuses to start without a valid AI_KEY_ENCRYPTION_KEYS (NFR Design Q1)', () => {
    const env = {
      DATABASE_URL_SYSTEM: 'postgres://x',
      SYSTEM_TOKEN_WORKER: SYSTEM_TOKENS.worker,
    };
    expect(() => installConfig(env)).toThrow(/AI_KEY_ENCRYPTION_KEYS/);
    expect(() => installConfig({ ...env, AI_KEY_ENCRYPTION_KEYS: '1:tooshort' })).toThrow(
      /AI_KEY_ENCRYPTION_KEYS/,
    );
    const good = `2:${randomBytes(32).toString('base64')}`;
    const config = installConfig({ ...env, AI_KEY_ENCRYPTION_KEYS: good });
    expect(config.aiKeys.current).toBe(2);
    // The error names the variable only, never its value.
    try {
      installConfig({ ...env, AI_KEY_ENCRYPTION_KEYS: `1:${'A'.repeat(10)}` });
    } catch (e) {
      expect((e as Error).message).not.toContain('AAAAAAAAAA');
    }
  });
});
