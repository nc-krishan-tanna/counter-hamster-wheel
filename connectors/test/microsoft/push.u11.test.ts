import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScopeSelection } from '../../src/contract.ts';
import { createMicrosoftConnector } from '../../src/microsoft/index.ts';
import { clearTokenCache } from '../../src/microsoft/token.ts';
import type { FakeMicrosoft } from './fake-microsoft.ts';
import {
  advance,
  channelScope,
  credentials,
  ctxOf,
  DAY,
  folderScope,
  libraryScope,
  onedriveScope,
  useFakeClock,
  world,
} from './helpers.ts';

const connector = createMicrosoftConnector();
const CALLBACK = 'https://ce.example/push/generated-token';
const LIFETIME_MS = 42_300 * 60_000;
const failure = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: unknown) => e as Error,
  );
const subscribe = (fake: FakeMicrosoft, scopes: ScopeSelection[]) =>
  connector.subscribe!({ credentials: credentials(), scopes, callbackUrl: CALLBACK }, ctxOf(fake));
const renew = (fake: FakeMicrosoft, subscriptionId: string) =>
  connector.renew!({ credentials: credentials(), subscriptionId }, ctxOf(fake));
const unsubscribe = (fake: FakeMicrosoft, subscriptionId: string) =>
  connector.unsubscribe!({ credentials: credentials(), subscriptionId }, ctxOf(fake));
const byMethod = (fake: FakeMicrosoft, method: string) =>
  fake
    .graphRequests()
    .filter((r) => r.method === method && r.path.startsWith('/v1.0/subscriptions'));

/** subscribe, renew, unsubscribe (W8; BR5.1 to BR5.3, BR5.5, NFR5.23, NFR5.25). */
describe('Graph subscriptions', () => {
  beforeEach(() => {
    clearTokenCache();
    useFakeClock();
  });
  afterEach(() => vi.useRealTimers());

  it('one subscription per drive feed on its root, changeType updated, the callback, the secret as clientState, 42,300 minutes', async () => {
    const fake = world();
    fake.maxSubscriptionMinutes = 10_000_000;
    const result = await subscribe(fake, [
      libraryScope('d-docs'),
      folderScope('d-docs', 'f-hr'),
      onedriveScope('d-od-alice'),
      channelScope('t-eng', 'c-gen'),
    ]);
    expect(result.secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const subs = [...fake.subscriptions.values()];
    expect(subs.map((x) => x.resource).sort()).toEqual([
      '/drives/d-docs/root',
      '/drives/d-od-alice/root',
    ]);
    const expected = new Date(Date.now() + LIFETIME_MS).toISOString();
    for (const sub of subs)
      expect(sub).toMatchObject({
        notificationUrl: CALLBACK,
        clientState: result.secret,
        expirationDateTime: expected,
      });
    expect(byMethod(fake, 'POST').map((r) => JSON.parse(r.body).changeType)).toEqual([
      'updated',
      'updated',
    ]);
    expect(result.expiresAt).toBe(expected);
    expect(result.subscriptionId.length).toBeLessThanOrEqual(400);
  });

  it('returns the earliest expiry Graph granted', async () => {
    const fake = world();
    fake.maxSubscriptionMinutes = 60;
    const result = await subscribe(fake, [libraryScope('d-docs'), onedriveScope('d-od-alice')]);
    expect(result.expiresAt).toBe(new Date(Date.now() + 60 * 60_000).toISOString());
  });

  it('no drive feeds is not-supported; more than 10 feeds is refused before any create', async () => {
    const fake = world();
    expect(await failure(subscribe(fake, [channelScope('t-eng', 'c-gen')]))).toMatchObject({
      code: 'not-supported',
      message: 'nothing to watch',
    });
    const scopes = Array.from({ length: 11 }, (_, n) => {
      fake.drive({ id: `d-many-${n}`, name: `Library ${n}`, driveType: 'documentLibrary' });
      return libraryScope(`d-many-${n}`);
    });
    expect(await failure(subscribe(fake, scopes))).toMatchObject({
      code: 'not-supported',
      message: 'too many libraries and OneDrives for instant updates',
    });
    expect(byMethod(fake, 'POST')).toHaveLength(0);
  });

  it('one failed create deletes those already made and throws its code', async () => {
    const fake = world();
    fake.fail('POST /v1.0/subscriptions', { status: 429, retryAfter: '7', skip: 1 });
    expect(
      await failure(subscribe(fake, [libraryScope('d-docs'), onedriveScope('d-od-alice')])),
    ).toMatchObject({ code: 'rate-limited', retryAfterSeconds: 7 });
    expect(fake.subscriptions.size).toBe(0);
    expect(byMethod(fake, 'DELETE')).toHaveLength(1);
  });

  it('renew extends each subscription and returns the earliest expiry', async () => {
    const fake = world();
    const { subscriptionId } = await subscribe(fake, [
      libraryScope('d-docs'),
      onedriveScope('d-od-alice'),
    ]);
    advance(20 * DAY);
    const { expiresAt } = await renew(fake, subscriptionId);
    const expected = new Date(Date.now() + LIFETIME_MS).toISOString();
    expect(expiresAt).toBe(expected);
    expect(byMethod(fake, 'PATCH')).toHaveLength(2);
    for (const sub of fake.subscriptions.values()) expect(sub.expirationDateTime).toBe(expected);
  });

  it('renew of a subscription Graph no longer knows, or of an id that cannot be read, is not-supported', async () => {
    const fake = world();
    const { subscriptionId } = await subscribe(fake, [
      libraryScope('d-docs'),
      onedriveScope('d-od-alice'),
    ]);
    fake.subscriptions.delete([...fake.subscriptions.keys()][1]!);
    expect(await failure(renew(fake, subscriptionId))).toMatchObject({
      code: 'not-supported',
      message: 'Graph no longer knows the subscription; subscribe again',
    });
    expect(await failure(renew(fake, 'v1.garbage'))).toMatchObject({
      code: 'not-supported',
      message: 'the subscription id cannot be read; subscribe again',
    });
  });

  it('unsubscribe deletes each; one already gone counts as deleted; a bad id deletes nothing', async () => {
    const fake = world();
    const { subscriptionId } = await subscribe(fake, [
      libraryScope('d-docs'),
      onedriveScope('d-od-alice'),
    ]);
    fake.subscriptions.delete([...fake.subscriptions.keys()][0]!);
    await unsubscribe(fake, subscriptionId);
    expect(fake.subscriptions.size).toBe(0);
    expect(byMethod(fake, 'DELETE')).toHaveLength(2);
    const before = fake.requests.length;
    await unsubscribe(fake, 'not-an-id');
    expect(fake.requests.length).toBe(before);
  });
});

/** verifyPush (BR5.4, NFR5.23): no network call. */
describe('verifyPush', () => {
  const SECRET = 'S'.repeat(43);
  const verify = (o: { query?: Record<string, string>; body?: string; secret?: string }) =>
    connector.verifyPush!({
      headers: {},
      query: o.query ?? {},
      body: new TextEncoder().encode(o.body ?? ''),
      secret: o.secret ?? SECRET,
    });
  const notification = (...states: (string | undefined)[]) =>
    JSON.stringify({
      value: states.map((clientState) => ({ clientState, resource: 'drives/x/root' })),
    });

  it('a validation token is echoed as 200 text/plain, also with an empty secret', async () => {
    for (const secret of [SECRET, ''])
      expect(await verify({ query: { validationToken: 'Validation: Token 123' }, secret })).toEqual(
        {
          valid: true,
          challengeResponse: {
            status: 200,
            contentType: 'text/plain',
            body: 'Validation: Token 123',
          },
        },
      );
    expect(await verify({ query: { validationToken: 'x'.repeat(1024) } })).toMatchObject({
      valid: true,
    });
  });

  it('an empty, longer than 1,024 or non-printable validation token is invalid', async () => {
    for (const validationToken of ['', 'x'.repeat(1025), 'bad\ntoken', 'café'])
      expect(await verify({ query: { validationToken } })).toEqual({ valid: false });
  });

  it('a notification is valid only when every clientState matches the secret', async () => {
    expect(await verify({ body: notification(SECRET, SECRET) })).toEqual({ valid: true });
    for (const o of [
      { body: notification(SECRET), secret: '' },
      { body: 'not json' },
      { body: JSON.stringify({ value: [] }) },
      { body: notification(SECRET, 'S'.repeat(42)) },
      { body: notification(SECRET, 'T'.repeat(43)) },
      { body: notification(undefined) },
    ])
      expect(await verify(o)).toEqual({ valid: false });
  });
});
