import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { checkEndpointAddress, type Resolver } from '../../src/ai-gateway/address-guard.ts';
import { createGuardedFetch, GuardError } from '../../src/ai-gateway/guarded-fetch.ts';
import { startStubProvider, type StubProvider } from '../../../test/stub-model-provider.ts';

const to =
  (...addresses: string[]): Resolver =>
  async () =>
    addresses;

/** NFR5.4, NFR5.6, NFR10.1 (security design, Outbound connections) with a stubbed resolver. */
describe('endpoint address check', () => {
  const BLOCKED = [
    '0.1.2.3',
    '10.0.0.5',
    '100.64.0.1',
    '127.0.0.1',
    '169.254.169.254',
    '172.16.0.1',
    '192.0.0.8',
    '192.168.1.1',
    '198.18.0.1',
    '224.0.0.1',
    '240.0.0.1',
    '255.255.255.255',
    '::',
    '::1',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1',
    'ff02::1',
    '::ffff:10.0.0.1',
    '::ffff:127.0.0.1',
    '::10.0.0.1',
    '64:ff9b::a00:1',
    '2002:a00:1::1',
    '2001:0:1::1',
  ];

  it.each(BLOCKED)('refuses %s on the hosted service and accepts it self-hosted', async (ip) => {
    const endpoint = 'https://models.example/v1';
    expect(
      await checkEndpointAddress(endpoint, { installMode: 'hosted', resolve: to(ip) }),
    ).toMatchObject({ ok: false, code: 'address-not-allowed' });
    expect(
      await checkEndpointAddress(endpoint, { installMode: 'self-hosted', resolve: to(ip) }),
    ).toMatchObject({ ok: true, address: ip });
  });

  it('accepts public IPv4 and IPv6 addresses on the hosted service', async () => {
    for (const ip of ['93.184.216.34', '2606:4700::1111'])
      expect(
        await checkEndpointAddress('https://models.example/v1', {
          installMode: 'hosted',
          resolve: to(ip),
        }),
      ).toMatchObject({ ok: true, address: ip });
  });

  it('refuses a name when any of its addresses is blocked', async () => {
    expect(
      await checkEndpointAddress('https://models.example', {
        installMode: 'hosted',
        resolve: to('93.184.216.34', '10.1.1.1'),
      }),
    ).toMatchObject({ ok: false, code: 'address-not-allowed' });
  });

  it('checks an address literal without resolving it', async () => {
    const resolve: Resolver = async () => {
      throw new Error('should not resolve');
    };
    expect(
      await checkEndpointAddress('https://10.0.0.5/v1', { installMode: 'hosted', resolve }),
    ).toMatchObject({ ok: false, code: 'address-not-allowed' });
    expect(
      await checkEndpointAddress('https://[::1]:8443/v1', { installMode: 'hosted', resolve }),
    ).toMatchObject({ ok: false, code: 'address-not-allowed' });
  });

  it('refuses http and user-info on the hosted service, allows http self-hosted', async () => {
    const pub = to('93.184.216.34');
    expect(
      await checkEndpointAddress('http://models.example', { installMode: 'hosted', resolve: pub }),
    ).toMatchObject({ ok: false, code: 'address-not-allowed' });
    expect(
      await checkEndpointAddress('https://u:p@models.example', {
        installMode: 'hosted',
        resolve: pub,
      }),
    ).toMatchObject({ ok: false, code: 'address-not-allowed' });
    expect(
      await checkEndpointAddress('http://ollama.lan:11434/v1', {
        installMode: 'self-hosted',
        resolve: to('192.168.1.20'),
      }),
    ).toMatchObject({ ok: true });
  });

  it.each(['not a url', 'ftp://models.example', 'https://', 'javascript:alert(1)'])(
    'calls %s malformed in both modes',
    async (endpoint) => {
      for (const installMode of ['hosted', 'self-hosted'] as const)
        expect(
          await checkEndpointAddress(endpoint, { installMode, resolve: to('93.184.216.34') }),
        ).toMatchObject({ ok: false, code: 'invalid-endpoint' });
    },
  );

  it('reports a name that does not resolve as unreachable', async () => {
    const resolve: Resolver = async () => {
      throw Object.assign(new Error('not found'), { code: 'ENOTFOUND' });
    };
    expect(
      await checkEndpointAddress('https://nowhere.example', { installMode: 'hosted', resolve }),
    ).toMatchObject({ ok: false, code: 'unreachable' });
  });
});

describe('guarded fetch', () => {
  let stub: StubProvider;
  beforeAll(async () => {
    stub = await startStubProvider();
  });
  afterAll(() => stub.close());
  beforeEach(() => {
    stub.mode = 'ok';
    stub.requests.length = 0;
  });

  const post = (f: typeof fetch, url: string, signal?: AbortSignal) =>
    f(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'm' }),
      ...(signal ? { signal } : {}),
    });

  it('connects to the address it checked, never resolving twice', async () => {
    let lookups = 0;
    const f = createGuardedFetch({
      installMode: 'self-hosted',
      resolve: async () => {
        lookups += 1;
        return ['127.0.0.1'];
      },
    });
    const res = await post(f, `http://models.example:${stub.port}/v1/chat/completions`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ object: 'chat.completion' });
    expect(lookups).toBe(1);
    expect(stub.requests[0]).toMatchObject({
      host: `models.example:${stub.port}`,
      path: '/v1/chat/completions',
      body: { model: 'm' },
    });
  });

  it('refuses a name that now resolves inward, sending nothing (hosted)', async () => {
    const f = createGuardedFetch({ installMode: 'hosted', resolve: to('10.0.0.1') });
    await expect(post(f, 'https://models.example/v1/chat/completions')).rejects.toMatchObject({
      name: 'GuardError',
      kind: 'address-not-allowed',
    });
    expect(stub.requests).toHaveLength(0);
  });

  it('refuses redirects instead of following them', async () => {
    stub.mode = 'redirect';
    const f = createGuardedFetch({ installMode: 'self-hosted', resolve: to('127.0.0.1') });
    const error = await post(f, `http://models.example:${stub.port}/v1/x`).catch((e) => e);
    expect(error).toBeInstanceOf(GuardError);
    expect(error.kind).toBe('redirect');
    expect(stub.requests).toHaveLength(1);
  });

  it('stops reading past 1 MB', async () => {
    stub.mode = 'oversize';
    const f = createGuardedFetch({ installMode: 'self-hosted', resolve: to('127.0.0.1') });
    await expect(post(f, `http://models.example:${stub.port}/v1/x`)).rejects.toMatchObject({
      kind: 'oversize',
    });
  });

  it('the abort signal cuts off a stalled reply', async () => {
    stub.mode = 'stall';
    const f = createGuardedFetch({ installMode: 'self-hosted', resolve: to('127.0.0.1') });
    const started = Date.now();
    const error = await post(
      f,
      `http://models.example:${stub.port}/v1/x`,
      AbortSignal.timeout(200),
    ).catch((e) => e);
    expect(['AbortError', 'TimeoutError']).toContain(error.name);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('reports a refused connection as unreachable', async () => {
    const f = createGuardedFetch({ installMode: 'self-hosted', resolve: to('127.0.0.1') });
    await expect(post(f, 'http://models.example:1/v1/x')).rejects.toMatchObject({
      kind: 'unreachable',
    });
  });
});

describe('guarded fetch over TLS', () => {
  let tls: StubProvider;
  beforeAll(async () => {
    tls = await startStubProvider({ tls: 'model.test' });
  });
  afterAll(() => tls.close());

  it('checks the certificate against the original name, not the address', async () => {
    const f = createGuardedFetch({
      installMode: 'self-hosted',
      resolve: to('127.0.0.1'),
      ca: tls.ca,
    });
    const ok = await f(`https://model.test:${tls.port}/v1/chat/completions`, {
      method: 'POST',
      body: '{}',
    });
    expect(ok.status).toBe(200);
    // Same address, other name: the certificate does not match, so nothing is accepted.
    await expect(
      f(`https://other.test:${tls.port}/v1/chat/completions`, { method: 'POST', body: '{}' }),
    ).rejects.toMatchObject({ kind: 'unreachable' });
  });
});
