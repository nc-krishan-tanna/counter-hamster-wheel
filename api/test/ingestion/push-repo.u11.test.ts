import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as repo from '../../src/ingestion/repo.ts';
import { u8Fixture, type U8Fixture } from './fixture.ts';

const hashOf = () => createHash('sha256').update(randomUUID()).digest('hex');
const SEALED = { keyVersion: 1, nonce: 'n', ciphertext: 'c', authTag: 'a' };

/** U11 NFR5.24 (security design, The U8 push changes): the pending push token in the repository. */
describe('pending push tokens in the repository', () => {
  let f: U8Fixture;

  beforeAll(async () => {
    f = await u8Fixture();
    await f.kind();
  });
  afterAll(() => f.close());
  beforeEach(() => f.resetIngestion());

  const pushRow = (connectionId: string) =>
    f.row('push_subscriptions', { connection_id: connectionId });

  it('setPendingPushToken creates the row when there is none', async () => {
    const c = await f.connection('acme');
    const pending = hashOf();
    const now = new Date('2026-12-08T10:00:00.000Z');
    await f.inOrg('acme', (trx) => repo.setPendingPushToken(trx, c, pending, now));
    expect(await pushRow(c)).toMatchObject({
      token_hash: null,
      pending_token_hash: pending,
      pending_since: now,
      provider_subscription_id: null,
      sealed_secret: null,
    });
  });

  it('setPendingPushToken on an existing row sets only the pending columns', async () => {
    const c = await f.connection('acme');
    const active = hashOf();
    const expiresAt = new Date('2026-12-30T00:00:00.000Z');
    await f.inOrg('acme', (trx) =>
      repo.upsertPushSubscription(trx, c, {
        tokenHash: active,
        subscriptionId: 'sub-1',
        expiresAt,
        sealedSecret: SEALED,
      }),
    );
    const pending = hashOf();
    await f.inOrg('acme', (trx) => repo.setPendingPushToken(trx, c, pending, new Date()));
    expect(await pushRow(c)).toMatchObject({
      token_hash: active,
      provider_subscription_id: 'sub-1',
      expires_at: expiresAt,
      sealed_secret: SEALED,
      pending_token_hash: pending,
    });
  });

  it('upsertPushSubscription (subscribed) stores the token as active and clears pending only when it is the pending one', async () => {
    const c = await f.connection('acme');
    const first = hashOf();
    await f.inOrg('acme', (trx) => repo.setPendingPushToken(trx, c, first, new Date()));
    await f.inOrg('acme', (trx) =>
      repo.upsertPushSubscription(trx, c, {
        tokenHash: first,
        subscriptionId: 'sub-1',
        expiresAt: null,
        sealedSecret: SEALED,
      }),
    );
    expect(await pushRow(c)).toMatchObject({
      token_hash: first,
      provider_subscription_id: 'sub-1',
      pending_token_hash: null,
      pending_since: null,
    });

    // A second, overlapping plan's pending token survives an older job's report.
    const second = hashOf();
    const third = hashOf();
    await f.inOrg('acme', (trx) => repo.setPendingPushToken(trx, c, third, new Date()));
    await f.inOrg('acme', (trx) =>
      repo.upsertPushSubscription(trx, c, {
        tokenHash: second,
        subscriptionId: 'sub-2',
        expiresAt: null,
        sealedSecret: SEALED,
      }),
    );
    expect(await pushRow(c)).toMatchObject({ token_hash: second, pending_token_hash: third });
  });

  it('clearPendingPushToken clears only its own hash, and deletes a row left with no active token', async () => {
    const withActive = await f.connection('acme');
    const active = hashOf();
    const pending = hashOf();
    await f.inOrg('acme', (trx) =>
      repo.upsertPushSubscription(trx, withActive, {
        tokenHash: active,
        subscriptionId: 'sub-1',
        expiresAt: null,
        sealedSecret: SEALED,
      }),
    );
    await f.inOrg('acme', (trx) => repo.setPendingPushToken(trx, withActive, pending, new Date()));
    await f.inOrg('acme', (trx) => repo.clearPendingPushToken(trx, withActive, hashOf()));
    expect(await pushRow(withActive)).toMatchObject({ pending_token_hash: pending });
    await f.inOrg('acme', (trx) => repo.clearPendingPushToken(trx, withActive, pending));
    expect(await pushRow(withActive)).toMatchObject({
      token_hash: active,
      provider_subscription_id: 'sub-1',
      sealed_secret: SEALED,
      pending_token_hash: null,
      pending_since: null,
    });

    const firstSubscribe = await f.connection('acme');
    await f.inOrg('acme', (trx) =>
      repo.setPendingPushToken(trx, firstSubscribe, pending, new Date()),
    );
    await f.inOrg('acme', (trx) => repo.clearPendingPushToken(trx, firstSubscribe, pending));
    expect(await pushRow(firstSubscribe)).toBeUndefined();
  });

  it('getPushSubscription reads a row with a null token_hash without error', async () => {
    const c = await f.connection('acme');
    await f.inOrg('acme', (trx) => repo.setPendingPushToken(trx, c, hashOf(), new Date()));
    expect(await f.inOrg('acme', (trx) => repo.getPushSubscription(trx, c))).toEqual({
      subscriptionId: null,
      expiresAt: null,
      sealedSecret: null,
      listenerUntil: null,
    });
  });
});
