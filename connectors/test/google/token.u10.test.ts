import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { importSPKI, jwtVerify } from 'jose';
import { parseCredentials } from '../../src/google/credentials.ts';
import { READ_ONLY_SCOPES } from '../../src/google/manifest.ts';
import {
  MAX_CACHED_TOKENS,
  allow,
  clearTokenCache,
  openSession,
  tokenCacheSize,
  tokenFor,
} from '../../src/google/token.ts';
import { ERROR_BODY_MARKER } from './fake-google.ts';
import {
  ADMIN,
  ALICE,
  EVE,
  KEYS,
  advance,
  credentials,
  ctxOf,
  keyPair,
  useFakeClock,
  world,
} from './helpers.ts';

const tokenRequests = (fake: ReturnType<typeof world>) =>
  fake.requests.filter((r) => r.path === '/token');

/** GoogleAccessToken (BR1.4, BR6.3, NFR5.12, NFR5.14). */
describe('token minting', () => {
  beforeEach(() => {
    clearTokenCache();
    useFakeClock();
  });
  afterEach(() => vi.useRealTimers());

  it('signs an RS256 assertion with iss, sub, the BR1.4 scopes, aud, a one-hour exp and kid', async () => {
    const fake = world();
    const session = openSession(ctxOf(fake), parseCredentials(credentials()));
    expect(await tokenFor(session, ADMIN)).toMatch(/^fake-access-/);
    const [request] = tokenRequests(fake);
    const form = new URLSearchParams(request!.body);
    expect(form.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer');
    const { payload, protectedHeader } = await jwtVerify(
      form.get('assertion')!,
      await importSPKI(KEYS.publicKey, 'RS256'),
      { currentDate: new Date() },
    );
    expect(protectedHeader).toEqual({ alg: 'RS256', kid: 'generated-key-1' });
    expect(payload).toMatchObject({
      iss: 'reader@generated-project.iam.example.invalid',
      sub: ADMIN,
      aud: 'https://oauth2.googleapis.com/token',
      scope: READ_ONLY_SCOPES.join(' '),
    });
    expect(payload.exp! - payload.iat!).toBe(3600);
    expect(request!.origin).toBe('https://oauth2.googleapis.com');
  });

  it('reuses a cached token for the same key, subject and scopes', async () => {
    const fake = world();
    const creds = parseCredentials(credentials());
    await tokenFor(openSession(ctxOf(fake), creds), ADMIN);
    await tokenFor(openSession(ctxOf(fake), creds), ADMIN);
    expect(tokenRequests(fake)).toHaveLength(1);
  });

  it('does not reuse an entry within 5 minutes of expiry', async () => {
    const fake = world();
    const creds = parseCredentials(credentials());
    await tokenFor(openSession(ctxOf(fake), creds), ADMIN);
    advance((3599 - 301) * 1000);
    await tokenFor(openSession(ctxOf(fake), creds), ADMIN);
    expect(tokenRequests(fake)).toHaveLength(1);
    advance(2000);
    await tokenFor(openSession(ctxOf(fake), creds), ADMIN);
    expect(tokenRequests(fake)).toHaveLength(2);
  });

  it('gives a different key with the same private_key_id no cached token', async () => {
    const fake = world();
    await tokenFor(openSession(ctxOf(fake), parseCredentials(credentials())), ADMIN);
    const other = parseCredentials(credentials({ privateKey: keyPair().privateKey }));
    // The fake knows only the first key, so the second is refused rather than served from cache.
    await expect(tokenFor(openSession(ctxOf(fake), other), ADMIN)).rejects.toMatchObject({
      code: 'auth-expired',
    });
    expect(tokenRequests(fake)).toHaveLength(2);
  });

  it('never holds more than 1,000 entries', async () => {
    const fake = world();
    const session = openSession(ctxOf(fake), parseCredentials(credentials()));
    for (let i = 0; i <= MAX_CACHED_TOKENS; i += 1) {
      const email = `person-${i}@example-one.test`;
      fake.user({ email, name: `Person ${i}` });
      allow(session, email);
      await tokenFor(session, email);
    }
    expect(tokenCacheSize()).toBe(MAX_CACHED_TOKENS);
  }, 30_000);

  it('with useCache false always asks Google and never writes the cache', async () => {
    const fake = world();
    const creds = parseCredentials(credentials());
    await tokenFor(openSession(ctxOf(fake), creds, { useCache: false }), ADMIN);
    await tokenFor(openSession(ctxOf(fake), creds, { useCache: false }), ADMIN);
    expect(tokenCacheSize()).toBe(0);
    await tokenFor(openSession(ctxOf(fake), creds), ADMIN);
    expect(tokenRequests(fake)).toHaveLength(3);
  });

  it('refuses a subject outside the call set without asking Google (NFR5.18)', async () => {
    const fake = world();
    const session = openSession(ctxOf(fake), parseCredentials(credentials()));
    await expect(tokenFor(session, ALICE)).rejects.toThrow(/not one the call may act as/);
    expect(tokenRequests(fake)).toHaveLength(0);
  });
});

/** BR1.3: token refusals say what to fix, with no Google error text. */
describe('token refusals', () => {
  beforeEach(() => clearTokenCache());

  const refusal = async (prepare: (fake: ReturnType<typeof world>) => void, subject = ADMIN) => {
    const fake = world();
    prepare(fake);
    const session = openSession(ctxOf(fake), parseCredentials(credentials()));
    allow(session, subject);
    const error: unknown = await tokenFor(session, subject).then(
      () => new Error('expected a refusal'),
      (e: unknown) => e,
    );
    expect((error as Error).message).not.toContain(ERROR_BODY_MARKER);
    return error as Error;
  };

  it('unauthorized_client or access_denied: delegation is not allowed for the scopes', async () => {
    const e = await refusal((f) => {
      f.delegationRefused = true;
    });
    expect(e).toMatchObject({ code: 'auth-expired' });
    expect(e.message).toBe(
      `domain-wide delegation is not allowed for these scopes: ${READ_ONLY_SCOPES.join(', ')}`,
    );
    const denied = await refusal((f) =>
      f.fail('/token', { status: 400, error: 'access_denied', description: 'denied' }),
    );
    expect(denied.message).toMatch(/^domain-wide delegation is not allowed/);
  });

  it('invalid_grant for the subject: Google does not know the admin email', async () => {
    const e = await refusal(() => undefined, EVE);
    expect(e).toMatchObject({
      code: 'auth-expired',
      message: 'Google does not know the admin email, or it is not in this Workspace',
    });
  });

  it('invalid_grant for the key, or a deleted key: the key was refused or deleted', async () => {
    const e = await refusal((f) => f.deletedKeys.add('generated-key-1'));
    expect(e).toMatchObject({
      code: 'auth-expired',
      message: 'the service account key was refused or deleted',
    });
  });

  it('a 5xx or 429 from the token endpoint is a passing failure', async () => {
    expect(await refusal((f) => f.fail('/token', { status: 503 }))).toMatchObject({
      code: 'unavailable',
    });
    expect(await refusal((f) => f.fail('/token', { status: 429, retryAfter: '5' }))).toMatchObject({
      code: 'rate-limited',
      retryAfterSeconds: 5,
    });
  });
});
