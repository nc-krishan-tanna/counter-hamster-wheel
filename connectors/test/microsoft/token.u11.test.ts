import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseCredentials } from '../../src/microsoft/credentials.ts';
import {
  MAX_CACHED_TOKENS,
  accessToken,
  clearTokenCache,
  mint,
  openSession,
  tokenCacheSize,
} from '../../src/microsoft/token.ts';
import {
  ALL_ROLES,
  ERROR_BODY_MARKER,
  LOGIN,
  TENANT,
  type FakeMicrosoft,
} from './fake-microsoft.ts';
import {
  SECRET,
  SECRET_MARKER,
  advance,
  credentials,
  ctxOf,
  useFakeClock,
  world,
} from './helpers.ts';

const creds = (o: Parameters<typeof credentials>[0] = {}) => parseCredentials(credentials(o));
const failure = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: unknown) => e as Error,
  );

/** GraphAccessToken (BR1.4, BR6.3, NFR5.20, NFR5.21, NFR12.13; Q1 A). */
describe('token minting through MSAL', () => {
  beforeEach(() => clearTokenCache());

  it('sends one client-credentials request for the .default scope through ctx.fetch to the tenant token endpoint only', async () => {
    const fake = world();
    const token = await mint(ctxOf(fake), creds());
    expect(token.roles).toEqual(ALL_ROLES);
    expect(token.tid).toBe(TENANT);
    expect(fake.requests).toHaveLength(1);
    const [request] = fake.requests;
    expect(request!.method).toBe('POST');
    expect(request!.origin).toBe(LOGIN);
    expect(request!.path).toBe(`/${TENANT}/oauth2/v2.0/token`);
    const form = new URLSearchParams(request!.body);
    expect(form.get('grant_type')).toBe('client_credentials');
    expect(form.get('scope')).toContain('https://graph.microsoft.com/.default');
    expect(form.get('client_secret')).toBe(SECRET);
  });

  it('a token whose payload has no roles is auth-expired, never a guess', async () => {
    const fake = world();
    fake.noRolesClaim = true;
    expect(await failure(mint(ctxOf(fake), creds()))).toMatchObject({
      code: 'auth-expired',
      message: 'Microsoft returned a token U11 cannot check; try again or contact support',
    });
  });

  it.each([
    [90002, 'Microsoft does not know this tenant id'],
    [700016, 'this client id is not an app in the tenant'],
    [7000215, 'the client secret was refused or has expired'],
    [7000222, 'the client secret was refused or has expired'],
  ])('AADSTS%i gives its BR1.3 message without the error body', async (errorNo, message) => {
    const fake = world();
    fake.fail('/oauth2/v2.0/token', { status: errorNo === 7000215 ? 401 : 400, errorNo });
    const error = await failure(mint(ctxOf(fake), creds()));
    expect(error).toMatchObject({ code: 'auth-expired', message });
    expect(error!.message).not.toContain(ERROR_BODY_MARKER);
  });

  it('the real refusals of the fake map the same way: unknown tenant, unknown app, wrong secret', async () => {
    const fake = world();
    expect(
      await failure(mint(ctxOf(fake), creds({ tenantId: '11111111-2222-4333-8444-555555555555' }))),
    ).toMatchObject({ message: 'Microsoft does not know this tenant id' });
    expect(
      await failure(mint(ctxOf(fake), creds({ clientId: '11111111-2222-4333-8444-555555555555' }))),
    ).toMatchObject({ message: 'this client id is not an app in the tenant' });
    const wrong = await failure(
      mint(ctxOf(fake), creds({ clientSecret: `${SECRET_MARKER}-wrong` })),
    );
    expect(wrong).toMatchObject({ message: 'the client secret was refused or has expired' });
    expect(wrong!.message).not.toContain(SECRET_MARKER);
  });

  it('a token endpoint that cannot be reached is unavailable', async () => {
    const fake = world();
    fake.fail('/oauth2/v2.0/token', { network: true });
    expect(await failure(mint(ctxOf(fake), creds()))).toMatchObject({ code: 'unavailable' });
  });
});

describe('token cache (NFR5.21, BR6.3)', () => {
  beforeEach(() => {
    clearTokenCache();
    useFakeClock();
  });
  afterEach(() => vi.useRealTimers());

  const tokenOnce = (fake: FakeMicrosoft, o: Parameters<typeof credentials>[0] = {}) =>
    accessToken(openSession(ctxOf(fake), creds(o)));

  it('reuses a token for the same tenant, client and secret', async () => {
    const fake = world();
    const first = await tokenOnce(fake);
    expect(await tokenOnce(fake)).toBe(first);
    expect(fake.tokenRequests()).toHaveLength(1);
  });

  it('does not reuse a token within 5 minutes of its expiry', async () => {
    const fake = world();
    await tokenOnce(fake);
    advance(3_599_000 - 5 * 60_000 + 1);
    await tokenOnce(fake);
    expect(fake.tokenRequests()).toHaveLength(2);
  });

  it('a changed secret gets no cached token', async () => {
    const fake = world();
    await tokenOnce(fake);
    fake.secret = `${SECRET}-replaced`;
    await tokenOnce(fake, { clientSecret: `${SECRET}-replaced` });
    expect(fake.tokenRequests()).toHaveLength(2);
  });

  it('useCache false always mints and never writes the cache', async () => {
    const fake = world();
    await accessToken(openSession(ctxOf(fake), creds(), { useCache: false }));
    await accessToken(openSession(ctxOf(fake), creds(), { useCache: false }));
    expect(fake.tokenRequests()).toHaveLength(2);
    expect(tokenCacheSize()).toBe(0);
  });

  it(`never holds more than ${MAX_CACHED_TOKENS} entries, dropping the oldest`, async () => {
    const fake = world();
    for (let n = 0; n <= MAX_CACHED_TOKENS; n += 1) {
      fake.secret = `generated-${n}`;
      await tokenOnce(fake, { clientSecret: `generated-${n}` });
    }
    expect(tokenCacheSize()).toBe(MAX_CACHED_TOKENS);
    fake.secret = 'generated-0';
    await tokenOnce(fake, { clientSecret: 'generated-0' });
    expect(fake.tokenRequests()).toHaveLength(MAX_CACHED_TOKENS + 2);
  }, 60_000);
});
