import { beforeEach, describe, expect, it } from 'vitest';
import { graphGet, graphUrl } from '../../src/microsoft/client.ts';
import { parseCredentials } from '../../src/microsoft/credentials.ts';
import { isRefusal } from '../../src/microsoft/errors.ts';
import { userPageSchema } from '../../src/microsoft/schemas.ts';
import { clearTokenCache, openSession } from '../../src/microsoft/token.ts';
import { ERROR_BODY_MARKER, type FakeMicrosoft } from './fake-microsoft.ts';
import { credentials, ctxOf, world } from './helpers.ts';

const session = (fake: FakeMicrosoft, signal?: AbortSignal) =>
  openSession(ctxOf(fake, signal), parseCredentials(credentials()));
const usersOf = (s: ReturnType<typeof session>) =>
  graphGet(s, graphUrl('/users'), 'users.list', userPageSchema).then(
    () => null,
    (e: unknown) => e as Error & { code: string; retryAfterSeconds?: number },
  );

/** BR6.1, NFR5.26, NFR6.6: Microsoft refusals to C4 codes. */
describe('errors', () => {
  beforeEach(() => clearTokenCache());

  it('401 is auth-expired', async () => {
    const fake = world();
    fake.fail('GET /v1.0/users', { status: 401, code: 'InvalidAuthenticationToken' });
    expect(await usersOf(session(fake))).toMatchObject({ code: 'auth-expired' });
  });

  it('429 and 503 with Retry-After are rate-limited with its seconds, else 60', async () => {
    for (const [answer, seconds] of [
      [{ status: 429, retryAfter: '7' }, 7],
      [{ status: 503, retryAfter: '12' }, 12],
      [{ status: 429 }, 60],
    ] as const) {
      const fake = world();
      fake.fail('GET /v1.0/users', answer);
      expect(await usersOf(session(fake))).toMatchObject({
        code: 'rate-limited',
        retryAfterSeconds: seconds,
      });
    }
  });

  it('other 5xx and network errors are unavailable; an aborted signal is timeout', async () => {
    for (const answer of [{ status: 500 }, { status: 503 }, { status: 502 }, { network: true }]) {
      const fake = world();
      fake.fail('GET /v1.0/users', answer);
      expect(await usersOf(session(fake))).toMatchObject({ code: 'unavailable' });
    }
    const controller = new AbortController();
    const fake = world();
    const s = session(fake, controller.signal);
    controller.abort();
    expect(await usersOf(s)).toMatchObject({
      code: 'timeout',
      message: 'the call to Microsoft ran past its time limit',
    });
  });

  it('404 and 410 resyncRequired reach the caller as refusals carrying only the Graph code', async () => {
    const fake = world();
    fake.fail('GET /v1.0/users', { status: 410, code: 'resyncRequired', times: 1 });
    const gone = await usersOf(session(fake));
    expect(isRefusal(gone, 410)).toBe(true);
    expect(gone).toMatchObject({ graphCode: 'resyncRequired' });
    fake.fail('GET /v1.0/users', { status: 404, code: 'itemNotFound', times: 1 });
    expect(isRefusal(await usersOf(session(fake)), 404)).toBe(true);
  });

  it('no message carries the Graph error body', async () => {
    for (const status of [400, 401, 403, 404, 409, 429, 500]) {
      const fake = world();
      fake.fail('GET /v1.0/users', { status });
      const error = await usersOf(session(fake));
      expect(error!.message).not.toContain(ERROR_BODY_MARKER);
      expect(error!.message).not.toContain('Generated detail');
    }
  });
});

/** NFR5.26 (security design, A 403 from Graph): withdrawn consent is told by a fresh token. */
describe('the 403 check', () => {
  beforeEach(() => clearTokenCache());

  it('a 403 with a permission withdrawn mints one fresh token and names the missing permission', async () => {
    const fake = world();
    const s = session(fake);
    await usersOf(s); // a cached token with every permission
    fake.roles = fake.roles.filter((r) => r !== 'User.Read.All');
    const error = await usersOf(s);
    expect(error).toMatchObject({
      code: 'auth-expired',
      message: 'admin consent is missing for: User.Read.All',
    });
    expect(fake.tokenRequests()).toHaveLength(2);
  });

  it("a 403 with every permission present is the caller's refusal, and a second 403 in the call mints nothing more", async () => {
    const fake = world();
    fake.refused.push('/users');
    const s = session(fake);
    const first = await usersOf(s);
    expect(isRefusal(first, 403)).toBe(true);
    const second = await usersOf(s);
    expect(isRefusal(second, 403)).toBe(true);
    expect(fake.tokenRequests()).toHaveLength(2);
    // A new call (session) may check again.
    await usersOf(session(fake));
    expect(fake.tokenRequests()).toHaveLength(3);
  });

  it('GraphAccessToTranscriptsDisabled has its own message', async () => {
    const fake = world();
    fake.fail('GET /v1.0/users', { status: 403, code: 'GraphAccessToTranscriptsDisabled' });
    expect(await usersOf(session(fake))).toMatchObject({
      code: 'not-supported',
      message: 'the tenant does not allow apps to read meeting transcripts',
    });
  });
});
