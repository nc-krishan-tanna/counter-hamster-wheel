import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Principal } from '../../src/access/principal.ts';
import { createAiGateway, type GatewayDeps } from '../../src/ai-gateway/complete.ts';
import { TEST_TIMEOUT_MS } from '../../src/ai-gateway/connection-test.ts';
import {
  createModelSettings,
  PROVIDER_NOTICE,
  UNENCRYPTED_NOTICE,
  type SaveInput,
} from '../../src/ai-gateway/settings.ts';
import { parseKeyring } from '../../src/ai-gateway/seal.ts';
import { ProblemError } from '../../src/domain/errors.ts';
import { startStubProvider, type StubProvider } from '../../../test/stub-model-provider.ts';
import { u2Fixture, type U2Fixture } from '../u2-fixture.ts';

const KEY = `test-key-not-real-${randomBytes(6).toString('hex')}`;

/** W1, W2, W5 (BR1.1 to BR1.6, BR2.1, BR2.4, BR4.1, NFR5.2, NFR5.5, NFR5.7, NFR15.1). */
describe('model settings and connection test', () => {
  let f: U2Fixture;
  let stub: StubProvider;
  let logs: Record<string, unknown>[];
  const ring = parseKeyring(`1:${randomBytes(32).toString('base64')}`);

  beforeAll(async () => {
    f = await u2Fixture();
    stub = await startStubProvider();
  });
  afterAll(async () => {
    await stub.close();
    await f.close();
  });
  beforeEach(async () => {
    stub.mode = 'ok';
    stub.reply = { ok: true };
    stub.requests.length = 0;
    logs = [];
    await f.su('DELETE FROM ai_model_configs');
    await f.su('DELETE FROM ai_provider_credentials');
    await f.su('DELETE FROM rate_limit_counters');
  });

  const settings = (over: Partial<GatewayDeps> = {}, testTimeoutMs?: number) => {
    const deps: GatewayDeps = {
      db: f.db,
      installMode: 'self-hosted',
      keyring: ring,
      resolve: async () => ['127.0.0.1'],
      providerBaseURL: { anthropic: `${stub.url}/v1` },
      log: (line) => void logs.push(line),
      ...over,
    };
    return createModelSettings(deps, createAiGateway(deps), testTimeoutMs ? { testTimeoutMs } : {});
  };
  const admin = (): Principal => ({
    kind: 'user',
    id: f.s.acme.ownerId,
    role: 'Admin',
    organisationId: f.s.acme.organisationId,
  });
  const local = (path = '/v1') => `http://models.example:${stub.port}${path}`;
  const anthropicSave: SaveInput = {
    main: { connection: 'provider', provider: 'anthropic', model: 'claude-main', key: KEY },
  };
  const fieldErrors = async (p: Promise<unknown>) => {
    const e = await p.catch((x) => x);
    expect(e).toBeInstanceOf(ProblemError);
    expect((e as ProblemError).code).toBe('validation-failed');
    return (e as ProblemError).errors;
  };
  const stored = async () =>
    (await f.su('SELECT count(*)::int AS n FROM ai_model_configs')).rows[0]?.n;

  it.each([
    ['no main model', {} as SaveInput, 'main', undefined],
    [
      'an unsupported provider',
      { main: { connection: 'provider', provider: 'acme-ai', model: 'm', key: KEY } },
      'main.provider',
      undefined,
    ],
    [
      'a provider without a key',
      { main: { connection: 'provider', provider: 'openai', model: 'm' } },
      'main.key',
      undefined,
    ],
    [
      'an empty model name',
      { main: { connection: 'provider', provider: 'openai', model: '', key: KEY } },
      'main.model',
      undefined,
    ],
    [
      'a malformed endpoint',
      { main: { connection: 'openai-compatible', endpoint: 'not a url', model: 'm' } },
      'main.endpoint',
      'invalid-endpoint',
    ],
    [
      'an unknown connection',
      { main: { connection: 'carrier-pigeon', model: 'm' } },
      'main.connection',
      undefined,
    ],
  ])(
    'refuses %s, naming the field, and stores nothing (BR1.2, BR1.3)',
    async (_n, input, field, code) => {
      const errors = await fieldErrors(settings().save(admin(), input as SaveInput));
      expect(errors).toContainEqual(expect.objectContaining({ field, ...(code ? { code } : {}) }));
      expect(await stored()).toBe(0);
      expect(stub.requests).toHaveLength(0);
    },
  );

  it('refuses a non-public endpoint on the hosted service, accepts it self-hosted (BR1.4)', async () => {
    const input: SaveInput = {
      main: { connection: 'openai-compatible', endpoint: 'https://models.example/v1', model: 'm' },
    };
    const hosted = settings({ installMode: 'hosted', resolve: async () => ['10.0.0.5'] });
    expect(await fieldErrors(hosted.save(admin(), input))).toContainEqual(
      expect.objectContaining({ field: 'main.endpoint', code: 'address-not-allowed' }),
    );
    const http = await fieldErrors(
      settings({ installMode: 'hosted', resolve: async () => ['93.184.216.34'] }).save(admin(), {
        main: { connection: 'openai-compatible', endpoint: 'http://models.example/v1', model: 'm' },
      }),
    );
    expect(http).toContainEqual(expect.objectContaining({ code: 'address-not-allowed' }));
    expect(await stored()).toBe(0);
  });

  it('only an Admin may read, save, test or remove (BR1.1)', async () => {
    const contributor = { ...admin(), id: f.s.acme.contributorId, role: 'Contributor' };
    const s = settings();
    for (const call of [
      () => s.read(contributor),
      () => s.save(contributor, anthropicSave),
      () => s.test(contributor),
      () => s.remove(contributor),
    ])
      await expect(call()).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('saves, tests and returns the view: key status, never the key (W1, BR2.1, NFR15.1)', async () => {
    const view = await settings().save(admin(), anthropicSave);
    expect(view).toMatchObject({
      configured: true,
      status: 'passing',
      main: {
        connection: 'provider',
        provider: 'anthropic',
        model: 'claude-main',
        keyStatus: { set: true, needsReentry: false },
      },
      lastTestResult: { outcome: 'ok', tier: 'main' },
      updatedBy: f.s.acme.ownerId,
      notice: PROVIDER_NOTICE,
    });
    expect(stub.requests).toHaveLength(1);
    const read = await settings().read(admin());
    const text = JSON.stringify([view, read, logs]);
    expect(text).not.toContain(KEY);
    expect(text).not.toContain(Buffer.from(KEY).toString('base64'));
    expect(text).not.toMatch(/credentialId|ciphertext/);
    // The plain key is nowhere in the database either.
    const dump = await f.su('SELECT row_to_json(c)::text AS r FROM ai_provider_credentials c');
    expect(JSON.stringify(dump.rows)).not.toContain(KEY);
    expect(logs).toContainEqual(
      expect.objectContaining({
        msg: 'ai settings',
        action: 'saved',
        organisationId: f.s.acme.organisationId,
        actor: f.s.acme.ownerId,
      }),
    );
  });

  it('a well-formed but wrong endpoint saves, and the test fails with its reason (BR1.5, AC6.6.2)', async () => {
    stub.mode = '404';
    const wrongPath = await settings().save(admin(), {
      main: { connection: 'openai-compatible', endpoint: local('/wrong'), model: 'm' },
    });
    expect(wrongPath).toMatchObject({
      status: 'failing',
      lastTestResult: { outcome: 'error', tier: 'main', code: 'model-not-found' },
    });
    expect(await stored()).toBe(1);
    const unreachable = await settings().save(admin(), {
      main: { connection: 'openai-compatible', endpoint: 'http://models.example:1/v1', model: 'm' },
    });
    expect(unreachable).toMatchObject({
      status: 'failing',
      lastTestResult: { code: 'unreachable' },
    });
  });

  it.each([
    ['401', 'authentication-failed'],
    ['429', 'rate-limited'],
    ['500', 'provider-error'],
    ['invalid-json', 'invalid-output'],
  ] as const)('maps a %s reply to %s with our own message', async (mode, code) => {
    stub.mode = mode;
    const view = await settings().save(admin(), anthropicSave);
    expect(view.status).toBe('failing');
    expect(view.lastTestResult).toMatchObject({ outcome: 'error', code });
    // Provider error text (which here echoes a fake key) never reaches the result.
    expect(JSON.stringify(view)).not.toMatch(/echoed|stub_error|not json at all/);
  });

  it('tests main and light at the same time, each with its own limit (NFR10.1)', async () => {
    expect(TEST_TIMEOUT_MS).toBe(15_000);
    stub.mode = 'stall';
    const started = Date.now();
    const view = await settings({}, 1000).save(admin(), {
      main: { connection: 'openai-compatible', endpoint: local(), model: 'main-m' },
      light: { connection: 'openai-compatible', endpoint: local(), model: 'light-m' },
    });
    // Run one after the other, two 1-second limits would take at least 2 seconds.
    expect(Date.now() - started).toBeLessThan(1900);
    expect(view.lastTestResult).toMatchObject({ outcome: 'error', tier: 'main', code: 'timeout' });
    expect(stub.requests.map((r) => r.body.model).sort()).toEqual(['light-m', 'main-m']);
  });

  it('the eleventh test in a window is refused, and a save past it skips its test (NFR5.7)', async () => {
    const s = settings();
    await s.save(admin(), anthropicSave); // counts as one
    for (let i = 0; i < 9; i += 1) await s.test(admin());
    expect(stub.requests).toHaveLength(10);
    const refused = await s.test(admin()).catch((e) => e);
    expect(refused).toMatchObject({ code: 'rate-limited' });
    expect(refused.retryAfter).toBeGreaterThan(0);
    const saved = await s.save(admin(), {
      main: { connection: 'provider', provider: 'anthropic', model: 'claude-other' },
    });
    expect(saved).toMatchObject({ status: 'untested', main: { model: 'claude-other' } });
    expect(stub.requests).toHaveLength(10);
    // Another organisation has its own count.
    const globex: Principal = {
      kind: 'user',
      id: f.s.globex.ownerId,
      role: 'Admin',
      organisationId: f.s.globex.organisationId,
    };
    expect((await s.save(globex, anthropicSave)).status).toBe('passing');
  });

  it('keeps a stored key only while the tier keeps its provider or endpoint (BR1.3, BR2.4)', async () => {
    const s = settings();
    await s.save(admin(), anthropicSave);
    const before = (await f.su('SELECT id FROM ai_provider_credentials')).rows;
    const again = await s.save(admin(), {
      main: { connection: 'provider', provider: 'anthropic', model: 'claude-newer' },
    });
    expect(again.main.keyStatus.set).toBe(true);
    expect((await f.su('SELECT id FROM ai_provider_credentials')).rows).toEqual(before);
    // Pointing the tier somewhere else never carries the old key there.
    const moved = await s.save(admin(), {
      main: { connection: 'openai-compatible', endpoint: local(), model: 'm' },
    });
    expect(moved.main.keyStatus.set).toBe(false);
    expect(stub.requests.at(-1)?.authorization).toBeUndefined();
    expect((await f.su('SELECT id FROM ai_provider_credentials')).rows).toEqual([]);
    // A new key replaces the old one completely.
    await s.save(admin(), anthropicSave);
    await s.save(admin(), anthropicSave);
    expect((await f.su('SELECT id FROM ai_provider_credentials')).rows).toHaveLength(1);
  });

  it('marks an http endpoint unencrypted when self-hosted (NFR5.5)', async () => {
    const view = await settings().save(admin(), {
      main: { connection: 'openai-compatible', endpoint: local(), model: 'm' },
    });
    expect(view.main.notice).toBe(UNENCRYPTED_NOTICE);
    const provider = await settings().save(admin(), anthropicSave);
    expect(provider.main.notice).toBeUndefined();
  });

  it('shows a key that needs re-entry, read without decrypting anything (BR2.3)', async () => {
    await settings().save(admin(), anthropicSave);
    await f.su('UPDATE ai_provider_credentials SET needs_reentry = true');
    const view = await settings({ keyring: undefined }).read(admin());
    expect(view).toMatchObject({ main: { keyStatus: { set: true, needsReentry: true } } });
  });

  it('removing deletes the settings and keys, and reads as not configured (W5)', async () => {
    const s = settings();
    await s.save(admin(), anthropicSave);
    await s.remove(admin());
    expect(await s.read(admin())).toEqual({ configured: false, notice: PROVIDER_NOTICE });
    expect((await f.su('SELECT count(*)::int AS n FROM ai_provider_credentials')).rows[0]?.n).toBe(
      0,
    );
    expect(logs).toContainEqual(expect.objectContaining({ msg: 'ai settings', action: 'removed' }));
    await expect(s.test(admin())).rejects.toMatchObject({ code: 'not-found' });
  });
});
