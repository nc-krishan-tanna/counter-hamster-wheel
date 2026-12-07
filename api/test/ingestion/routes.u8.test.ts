import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { testFixture, TEST_FIXTURE_KIND } from '@ce/connectors/test-fixture/index';
import { u8Api, SYSTEM_TOKENS, type U8Api } from './harness.ts';

/**
 * C1 `connections` tag (W2, W3; BR2.1 to BR2.8, BR4.4; NFR5.1, NFR5.2, NFR5.5 to NFR5.7;
 * AC1.9.1 to AC1.9.3): who may call, what is checked, and what is never answered.
 */
describe('connections routes', () => {
  let f: U8Api;
  let admin: string;
  let contributor: { id: string; cookie: string };

  beforeAll(async () => {
    f = await u8Api();
    admin = await f.ownerCookie('acme');
    contributor = await f.personCookie('acme', 'Contributor');
  });
  afterAll(() => f.close());
  beforeEach(async () => {
    await f.resetIngestion();
    testFixture.reset();
    f.clock.now = new Date();
  });

  const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: object) =>
    f.call({ method, url, cookie: admin, ...(body ? { body } : {}) });
  const create = (token: string, over: object = {}) =>
    call('POST', '/v1/connections', {
      kindId: TEST_FIXTURE_KIND,
      displayName: 'Generated connection',
      credentials: { token },
      ...over,
    });
  const ROUTES: [string, string][] = [
    ['GET', '/v1/connector-kinds'],
    ['GET', '/v1/connections'],
    ['POST', '/v1/connections'],
    ['PATCH', `/v1/connections/${randomUUID()}`],
    ['DELETE', `/v1/connections/${randomUUID()}`],
    ['GET', `/v1/connections/${randomUUID()}/scope-options`],
    ['POST', `/v1/connections/${randomUUID()}/sync`],
  ];

  describe('authentication and roles', () => {
    it('answers 401 without a credential on every route except the push route', async () => {
      for (const [method, url] of [
        ...ROUTES,
        ['GET', `/v1/uploads/${randomUUID()}`],
        ['GET', `/v1/source-documents/${randomUUID()}`],
      ] as [string, string][])
        expect(
          (await f.call({ method: method as 'GET', url, body: method === 'GET' ? undefined : {} }))
            .statusCode,
          `${method} ${url}`,
        ).toBe(401);
      const push = await f.call({
        method: 'POST',
        url: `/v1/connector-push/${'x'.repeat(43)}`,
        host: 'localhost',
        payload: '{}',
        headers: { 'content-type': 'application/json' },
      });
      expect(push.statusCode).toBe(202);
    });

    it('refuses non-Admins with 403 on connection routes', async () => {
      for (const [method, url] of ROUTES)
        expect(
          (
            await f.call({
              method: method as 'GET',
              url,
              cookie: contributor.cookie,
              ...(method === 'GET' ? {} : { body: {} }),
            })
          ).statusCode,
          `${method} ${url}`,
        ).toBe(403);
    });
  });

  describe('creating a connection', () => {
    it('tests the credentials, stores the connection waiting for its first sync, and answers the scope options', async () => {
      const token = `tok-${randomUUID()}`;
      const res = await create(token);
      expect(res.statusCode).toBe(201);
      const body = res.json();
      expect(body.connection).toMatchObject({
        kindId: TEST_FIXTURE_KIND,
        displayName: 'Generated connection',
        health: 'waiting-first-sync',
        scopes: [],
        credentialFieldsSet: ['token'],
      });
      expect(body.scopeOptions.map((s: { scopeId: string }) => s.scopeId)).toEqual([
        'folder-1',
        'folder-2',
        'channel-1',
      ]);
      expect(testFixture.calls(token)).toEqual(['testConnection', 'describeScopes']);
      const { rows } = await f.su(
        `SELECT action, subject_ref FROM admin_activity WHERE subject_ref = $1`,
        [`connection:${body.connection.connectionId}`],
      );
      expect(rows).toEqual([
        { action: 'connection-create', subject_ref: `connection:${body.connection.connectionId}` },
      ]);
    });

    it('a failed test stores nothing and answers 422 with the reason', async () => {
      const token = `tok-${randomUUID()}`;
      testFixture.script(token, { testError: 'auth-expired' });
      const res = await create(token);
      expect(res.statusCode).toBe(422);
      expect(JSON.stringify(res.json().errors)).toContain('auth-expired');
      const { rows } = await f.su(`SELECT 1 FROM connections WHERE kind_id = $1`, [
        TEST_FIXTURE_KIND,
      ]);
      expect(rows).toEqual([]);
    });

    it('an account connected to another organisation gets 409', async () => {
      const a = `tok-${randomUUID()}`;
      const b = `tok-${randomUUID()}`;
      testFixture.script(a, { externalAccountId: 'shared-account' });
      testFixture.script(b, { externalAccountId: 'shared-account' });
      const globex = await f.ownerCookie('globex');
      const first = await f.call({
        method: 'POST',
        url: '/v1/connections',
        org: 'globex',
        cookie: globex,
        body: { kindId: TEST_FIXTURE_KIND, displayName: 'Generated', credentials: { token: a } },
      });
      expect(first.statusCode).toBe(201);
      expect((await create(b)).statusCode).toBe(409);
    });

    it('refuses an unknown kind, a built-in kind, missing credential fields and unknown fields with 422', async () => {
      expect((await create('t', { kindId: 'no-such-kind' })).statusCode).toBe(422);
      expect((await create('t', { kindId: 'upload' })).statusCode).toBe(422);
      expect(
        (
          await call('POST', '/v1/connections', {
            kindId: TEST_FIXTURE_KIND,
            displayName: 'Generated',
            credentials: {},
          })
        ).statusCode,
      ).toBe(422);
      expect((await create(`tok-${randomUUID()}`, { extra: true })).statusCode).toBe(422);
    });
  });

  describe('scopes', () => {
    it('saves offered scopes, queues push setup and a first-run sync; scopes outside describeScopes get 422', async () => {
      const token = `tok-${randomUUID()}`;
      const id = (await create(token)).json().connection.connectionId as string;
      const bad = await call('PATCH', `/v1/connections/${id}`, { scopes: ['folder-9'] });
      expect(bad.statusCode).toBe(422);
      const ok = await call('PATCH', `/v1/connections/${id}`, {
        scopes: ['folder-1', 'channel-1'],
      });
      expect(ok.statusCode).toBe(200);
      expect(ok.json().scopes).toEqual([
        { scopeId: 'folder-1', kind: 'folder', label: 'Generated folder one' },
        { scopeId: 'channel-1', kind: 'channel', label: 'Generated channel' },
      ]);
      expect((await f.jobs('connection.sync')).map((j) => j.payload)).toEqual([
        { connectionId: id, trigger: 'first-run' },
      ]);
      expect((await f.jobs('connection.push-setup')).map((j) => j.payload)).toEqual([
        { connectionId: id },
      ]);
      const options = await call('GET', `/v1/connections/${id}/scope-options`);
      expect(options.json().scopeOptions).toHaveLength(3);
    });
  });

  describe('built-in upload connection', () => {
    it('disabling or removing it gets 409', async () => {
      const id = await f.uploadConnection('acme');
      expect((await call('PATCH', `/v1/connections/${id}`, { state: 'disabled' })).statusCode).toBe(
        409,
      );
      expect((await call('DELETE', `/v1/connections/${id}`)).statusCode).toBe(409);
    });
  });

  describe('responses', () => {
    it('never hold a credential value', async () => {
      const token = `tok-secret-${randomUUID()}`;
      const id = (await create(token)).json().connection.connectionId as string;
      for (const res of [
        await call('GET', '/v1/connections'),
        await call('PATCH', `/v1/connections/${id}`, { displayName: 'Renamed generated' }),
        await call('PATCH', `/v1/connections/${id}`, { credentials: { token: `${token}-2` } }),
      ]) {
        expect(res.statusCode).toBe(200);
        expect(res.body).not.toContain(token);
        expect(res.body).not.toContain('ciphertext');
      }
    });

    it('Sync now queues a sync on an active connection and gets 409 on a disabled one', async () => {
      await f.kind();
      const active = await f.connection('acme');
      const res = await call('POST', `/v1/connections/${active}/sync`);
      expect(res.statusCode).toBe(202);
      expect((await f.jobs('connection.sync')).map((j) => j.payload)).toEqual([
        { connectionId: active, trigger: 'sync-now' },
      ]);
      const disabled = await f.connection('acme', { state: 'disabled' });
      expect((await call('POST', `/v1/connections/${disabled}/sync`)).statusCode).toBe(409);
    });

    it('removing a connection marks it removed, queues content removal, and hides it', async () => {
      await f.kind();
      const id = await f.connection('acme');
      expect((await call('DELETE', `/v1/connections/${id}`)).statusCode).toBe(204);
      expect(await f.row('connections', { connection_id: id })).toMatchObject({
        state: 'removed',
      });
      expect((await f.jobs('source.remove-content')).map((j) => j.payload)).toEqual([
        { connectionId: id },
      ]);
      const list = (await call('GET', '/v1/connections')).json();
      expect(list.connections.map((c: { connectionId: string }) => c.connectionId)).not.toContain(
        id,
      );
      expect((await call('DELETE', `/v1/connections/${id}`)).statusCode).toBe(409);
    });

    it('GET /connector-kinds lists available, non-built-in kinds with their credential fields', async () => {
      const kinds = (await call('GET', '/v1/connector-kinds')).json().connectorKinds as {
        kindId: string;
      }[];
      // U10 adds production kinds (google-workspace) beside the fixture.
      expect(kinds).toContainEqual(
        expect.objectContaining({
          kindId: TEST_FIXTURE_KIND,
          credentialFields: [{ name: 'token', label: 'Test token', secret: true }],
          pushMode: 'webhook',
        }),
      );
      expect(kinds.map((k) => k.kindId)).not.toContain('upload');
    });
  });

  describe('health in the list', () => {
    it('shows health, last good sync, the error, failingOverAnHour and the banner names', async () => {
      await f.kind();
      const ok = await f.connection('acme', { health: 'ok' });
      await f.su(`UPDATE connections SET last_sync_at = now() WHERE connection_id = $1`, [ok]);
      const failed = await f.connection('acme', {
        health: 'failed',
        failureKind: 'access',
        failedSince: new Date(Date.now() - 2 * 3_600_000),
      });
      await f.su(
        `UPDATE connections SET display_name = 'Failing generated', last_error_code = 'auth-expired', last_error_message = 'auth-expired' WHERE connection_id = $1`,
        [failed],
      );
      const body = (await call('GET', '/v1/connections')).json();
      const byId = new Map(
        (body.connections as { connectionId: string }[]).map((c) => [c.connectionId, c]),
      );
      expect(byId.get(ok)).toMatchObject({
        health: 'ok',
        lastSyncAt: expect.any(String),
        failingOverAnHour: false,
      });
      expect(byId.get(failed)).toMatchObject({
        health: 'failed',
        lastError: { code: 'auth-expired', message: 'auth-expired' },
        failingOverAnHour: true,
      });
      expect(body.banner).toEqual(['Failing generated']);
    });
  });

  it('with ingestion, serves exactly the /v1 routes in api/openapi/v1.yaml (C1)', () => {
    const doc = JSON.parse(
      readFileSync(new URL('../../openapi/v1.yaml', import.meta.url), 'utf8'),
    ) as { paths: Record<string, Record<string, unknown>> };
    const documented = Object.entries(doc.paths)
      .flatMap(([path, ops]) => Object.keys(ops).map((m) => `${m.toUpperCase()} /v1${path}`))
      .sort();
    const served = f.app.registeredRoutes
      .filter((r) => /^(GET|POST|PUT|PATCH|DELETE) \/v1/.test(r))
      .sort();
    expect(served).toEqual(documented);
  });

  describe('bodies and internal routes', () => {
    it('unknown body fields get 422', async () => {
      await f.kind();
      const id = await f.connection('acme');
      expect((await call('PATCH', `/v1/connections/${id}`, { colour: 'red' })).statusCode).toBe(
        422,
      );
    });

    it('internal routes are refused on the public address and with a person’s session', async () => {
      await f.kind();
      const id = await f.connection('acme');
      const url = `/internal/ingestion/connections/${id}/sync-runs`;
      const publicAddress = await f.call({
        method: 'POST',
        url,
        token: SYSTEM_TOKENS.worker,
        body: { trigger: 'scheduled' },
      });
      expect(publicAddress.statusCode).toBe(404);
      const session = await f.call({
        method: 'POST',
        url,
        host: 'api',
        cookie: admin,
        headers: { 'x-organisation-id': f.s.acme.organisationId },
        body: { trigger: 'scheduled' },
      });
      expect(session.statusCode).toBe(401);
    });
  });
});
