import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decodeSubscription } from '../../src/google/cursor.ts';
import { createGoogleConnector } from '../../src/google/index.ts';
import { clearTokenCache } from '../../src/google/token.ts';
import {
  ALICE,
  BOB,
  NOW,
  at,
  credentials,
  ctxOf,
  driveScope,
  folderScope,
  personScope,
  useFakeClock,
  world,
} from './helpers.ts';

const connector = createGoogleConnector();
const CALLBACK = 'https://ce.example.org/v1/connector-push/generated-push-token';
const WEEK = 604_800_000;
const subscribe = (
  fake: ReturnType<typeof world>,
  scopes = [folderScope('f-alice'), driveScope('d-eng')],
) =>
  connector.subscribe!({ credentials: credentials(), scopes, callbackUrl: CALLBACK }, ctxOf(fake));
const watches = (fake: ReturnType<typeof world>) =>
  fake.requests.filter((r) => r.path === '/drive/v3/changes/watch');

/** W7 (BR5.1 to BR5.6, NFR5.16, NFR5.17). */
describe('push', () => {
  beforeEach(() => {
    clearTokenCache();
    useFakeClock();
  });
  afterEach(() => vi.useRealTimers());

  it('subscribe opens one channel per feed as its person, with the secret as token and the earliest expiry', async () => {
    const fake = world();
    fake.watchMaxMs = 3 * 86_400_000;
    const result = await subscribe(fake);
    expect(result.secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(result.expiresAt).toBe(new Date(NOW.getTime() + 3 * 86_400_000).toISOString());
    const sub = decodeSubscription(result.subscriptionId)!;
    expect(sub.baseId).toMatch(/^[A-Za-z0-9_-]{10}$/);
    expect(sub.actAs).toEqual([ALICE, BOB]);
    expect(fake.channels.map((c) => [c.id, c.subject, c.token, c.address, c.driveId])).toEqual([
      [`${sub.baseId}-0`, ALICE, result.secret, CALLBACK, undefined],
      [`${sub.baseId}-1`, BOB, result.secret, CALLBACK, 'd-eng'],
    ]);
    expect(sub.channels.map((c) => c.resourceId)).toEqual(fake.channels.map((c) => c.resourceId));
    const body = JSON.parse(watches(fake)[0]!.body) as Record<string, unknown>;
    expect(body).toMatchObject({ type: 'web_hook', expiration: NOW.getTime() + WEEK });
    // A fresh secret every time (BR5.7 relies on it).
    expect((await subscribe(fake)).secret).not.toBe(result.secret);
  });

  it('refuses with nothing to watch when only meeting scopes are chosen', async () => {
    await expect(subscribe(world(), [personScope(ALICE)])).rejects.toMatchObject({
      code: 'not-supported',
      message: 'nothing to watch',
    });
  });

  it('refuses a subscription id over 400 characters before any channel opens', async () => {
    const fake = world();
    const scopes = Array.from({ length: 8 }, (_, i) => {
      const person = at(`member-${i}-with-a-long-generated-name`);
      fake.user({ email: person, name: `Member ${i}` });
      fake.drive({ id: `d-${i}`, name: `D${i}`, members: [{ email: person, role: 'organizer' }] });
      return driveScope(`d-${i}`);
    });
    await expect(subscribe(fake, scopes)).rejects.toMatchObject({
      code: 'not-supported',
      message: 'too many folder owners and shared drives for instant updates',
    });
    expect(watches(fake)).toEqual([]);
  });

  it('a failed watch stops the channels already opened and throws its code', async () => {
    const fake = world();
    fake.fail('/changes/watch', { status: 503, skip: 1, times: 1 });
    await expect(subscribe(fake)).rejects.toMatchObject({ code: 'unavailable' });
    expect(fake.channels).toHaveLength(1);
    expect(fake.channels[0]!.active).toBe(false);
  });

  it('renew always asks for a fresh subscription', async () => {
    await expect(
      connector.renew!({ credentials: credentials(), subscriptionId: 'anything' }, ctxOf(world())),
    ).rejects.toMatchObject({
      code: 'not-supported',
      message: 'Google Drive channels cannot be extended; subscribe again',
    });
  });

  it('unsubscribe stops every channel as its person; one Google no longer knows counts as stopped', async () => {
    const fake = world();
    const { subscriptionId } = await subscribe(fake);
    fake.channels[1]!.active = false;
    await connector.unsubscribe!({ credentials: credentials(), subscriptionId }, ctxOf(fake));
    expect(fake.channels.every((c) => !c.active)).toBe(true);
    const stops = fake.requests.filter((r) => r.path === '/drive/v3/channels/stop');
    expect(stops.map((r) => [r.subject, JSON.parse(r.body)])).toEqual(
      fake.channels.map((c) => [c.subject, { id: c.id, resourceId: c.resourceId }]),
    );
  });

  it('unsubscribe throws another stop failure after trying every channel', async () => {
    const fake = world();
    const { subscriptionId } = await subscribe(fake);
    fake.fail('/channels/stop', { status: 500, times: 1 });
    await expect(
      connector.unsubscribe!({ credentials: credentials(), subscriptionId }, ctxOf(fake)),
    ).rejects.toMatchObject({ code: 'unavailable' });
    expect(fake.channels[1]!.active).toBe(false);
  });

  it('unsubscribe with a bad subscription id returns having stopped nothing', async () => {
    const fake = world();
    await connector.unsubscribe!(
      { credentials: credentials(), subscriptionId: 'bad!' },
      ctxOf(fake),
    );
    expect(fake.requests).toEqual([]);
  });

  describe('verifyPush', () => {
    const secret = 'S'.repeat(43);
    const verify = (headers: Record<string, string>) =>
      connector.verifyPush!({ headers, query: {}, body: new Uint8Array(), secret });

    it('accepts the right token, on the sync handshake too, whatever the header case', async () => {
      expect(
        await verify({ 'x-goog-channel-token': secret, 'x-goog-resource-state': 'change' }),
      ).toEqual({ valid: true });
      expect(
        await verify({ 'X-Goog-Channel-Token': secret, 'X-Goog-Resource-State': 'sync' }),
      ).toEqual({ valid: true });
    });

    it.each([
      ['missing', {}],
      ['of another length', { 'x-goog-channel-token': 'short' }],
      ['wrong', { 'x-goog-channel-token': 'T'.repeat(43) }],
    ])('refuses a token that is %s', async (_, headers) => {
      expect(await verify(headers)).toEqual({ valid: false });
    });
  });
});
