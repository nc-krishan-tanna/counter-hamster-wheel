import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Job } from '@ce/api/jobs/job-queue';
import { loadRegistry } from '@ce/connectors/registry';
import { testFixture } from '@ce/connectors/test-fixture/index';
import { u8Api, SYSTEM_TOKENS, type U8Api } from '../../../api/test/ingestion/harness.ts';
import {
  createIngestionApiClient,
  type IngestionApiClient,
} from '../../src/ingestion/api-client.ts';
import { createPushSetupHandler } from '../../src/ingestion/push-setup-handler.ts';

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** U10 BR5.7: when renew answers not-supported, unsubscribe the old subscription and subscribe afresh. */
describe('connection.push-setup: subscribe afresh when renew is not supported', () => {
  let f: U8Api;
  let api: IngestionApiClient;
  let token: string;
  let c: string;
  const fixture = loadRegistry({ testFlag: true }).available.find(
    (x) => x.manifest.kindId === 'test-fixture',
  )!;

  beforeAll(async () => {
    f = await u8Api({ garage: false });
    api = createIngestionApiClient({
      apiUrl: f.apiUrl,
      systemToken: SYSTEM_TOKENS.worker,
      host: 'api',
    });
  });
  afterAll(() => f.close());
  beforeEach(async () => {
    await f.resetIngestion();
    token = `tok-${randomUUID()}`;
    c = await f.connect('acme', token);
  });

  const job = (): Job => ({
    jobId: `connection.push-setup/${randomUUID()}`,
    organisationId: f.s.acme.organisationId,
    type: 'connection.push-setup',
    version: 1,
    payload: { connectionId: c },
    attempts: 1,
    maxAttempts: 3,
    createdAt: new Date(),
    runAfter: new Date(),
  });
  const setup = () =>
    createPushSetupHandler({
      api,
      keyring: f.keyring,
      connectors: [fixture],
      installMode: 'hosted',
      log: () => undefined,
    })(job());
  const sub = () => f.row('push_subscriptions', { connection_id: c });
  const conn = () => f.row('connections', { connection_id: c });
  const push = (pushToken: string, signature: string) =>
    f.call({
      method: 'POST',
      url: `/v1/connector-push/${pushToken}`,
      host: 'localhost',
      payload: '{}',
      headers: {
        'content-type': 'application/json',
        'x-forwarded-for': '203.0.113.9',
        'x-test-signature': signature,
      },
    });

  /** Subscribes once, then makes the subscription due for renewal. */
  async function dueSubscription() {
    testFixture.setScript(token, { pushSecret: 'generated-secret-old' });
    await setup();
    const [first] = testFixture.subscriptions(token);
    const oldToken = first!.callbackUrl.split('/').at(-1)!;
    await f.su(
      `UPDATE push_subscriptions SET expires_at = now() + interval '2 hours' WHERE connection_id = $1`,
      [c],
    );
    return { oldId: first!.subscriptionId, oldToken };
  }

  it('unsubscribes the old subscription, subscribes afresh and stores the new one; the old token stops working', async () => {
    const { oldId, oldToken } = await dueSubscription();
    testFixture.setScript(token, {
      renewError: 'not-supported',
      pushSecret: 'generated-secret-new',
    });
    await setup();

    const calls = testFixture.calls(token);
    expect(calls.slice(-3)).toEqual([`renew:${oldId}`, `unsubscribe:${oldId}`, 'subscribe']);
    const fresh = testFixture.subscriptions(token).at(-1)!;
    const newToken = fresh.callbackUrl.split('/').at(-1)!;
    expect(newToken).not.toBe(oldToken);
    expect(testFixture.subscriptions(token)[0]!.active).toBe(false);
    expect(await sub()).toMatchObject({
      provider_subscription_id: fresh.subscriptionId,
      token_hash: sha256(newToken),
    });
    expect(JSON.stringify(await sub())).not.toContain('generated-secret-new');
    expect(await conn()).toMatchObject({ push_active: true });

    // The old push address is unknown now (202, nothing queued); the new one works.
    expect((await push(oldToken, 'generated-secret-old')).statusCode).toBe(202);
    expect(await f.jobs('connection.sync')).toEqual([]);
    expect((await push(newToken, 'generated-secret-new')).statusCode).toBe(202);
    expect((await f.jobs('connection.sync')).map((j) => j.payload)).toEqual([
      { connectionId: c, trigger: 'push' },
    ]);
    expect((await push(newToken, 'generated-secret-old')).statusCode).toBe(401);
  });

  it('still subscribes afresh when unsubscribing the old subscription fails', async () => {
    const { oldId } = await dueSubscription();
    testFixture.setScript(token, { renewError: 'not-supported', unsubscribeError: 'unavailable' });
    await setup();
    expect(testFixture.calls(token).slice(-3)).toEqual([
      `renew:${oldId}`,
      `unsubscribe:${oldId}`,
      'subscribe',
    ]);
    const fresh = testFixture.subscriptions(token).at(-1)!;
    expect((await sub())!.provider_subscription_id).toBe(fresh.subscriptionId);
    expect(await conn()).toMatchObject({ push_active: true });
  });

  it('any other renew error keeps U8 behaviour: failed, push off, nothing subscribed', async () => {
    const { oldId } = await dueSubscription();
    testFixture.setScript(token, { renewError: 'unavailable' });
    await setup();
    expect(testFixture.calls(token).at(-1)).toBe(`renew:${oldId}`);
    expect(testFixture.subscriptions(token)).toHaveLength(1);
    expect((await sub())!.provider_subscription_id).toBe(oldId);
    expect(await conn()).toMatchObject({ push_active: false, health: 'waiting-first-sync' });
  });
});
