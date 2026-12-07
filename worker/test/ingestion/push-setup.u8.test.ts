import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Job } from '@ce/api/jobs/job-queue';
import { loadRegistry } from '@ce/connectors/registry';
import { testFixture } from '@ce/connectors/test-fixture/index';
import type { Connector } from '@ce/connectors/contract';
import { u8Api, SYSTEM_TOKENS, type U8Api } from '../../../api/test/ingestion/harness.ts';
import {
  createIngestionApiClient,
  type IngestionApiClient,
} from '../../src/ingestion/api-client.ts';
import { createListenHandler } from '../../src/ingestion/listen-handler.ts';
import { createPushSetupHandler } from '../../src/ingestion/push-setup-handler.ts';

const LISTEN_KIND = 'test-listen';

/** W6 (BR3.2, NFR10.5, NFR4.11): push subscriptions and listener stretches. */
describe('connection.push-setup and connection.listen', () => {
  let f: U8Api;
  let api: IngestionApiClient;
  let token: string;
  let c: string;
  // U10 adds production kinds to the registry; pick the fixture by kind.
  const fixture = loadRegistry({ testFlag: true }).available.find(
    (x) => x.manifest.kindId === 'test-fixture',
  );
  const listener: Connector = {
    ...fixture!,
    manifest: { ...fixture!.manifest, kindId: LISTEN_KIND, pushMode: 'listen' },
    subscribe: undefined,
    renew: undefined,
    unsubscribe: undefined,
    verifyPush: undefined,
  };

  beforeAll(async () => {
    f = await u8Api({ garage: false });
    api = createIngestionApiClient({
      apiUrl: f.apiUrl,
      systemToken: SYSTEM_TOKENS.worker,
      host: 'api',
    });
    await f.kind(LISTEN_KIND, { pushMode: 'listen' });
  });
  afterAll(() => f.close());
  beforeEach(async () => {
    await f.resetIngestion();
    token = `tok-${randomUUID()}`;
    c = await f.connect('acme', token);
  });

  const job = (type: string, payload: object): Job => ({
    jobId: `${type}/${randomUUID()}`,
    organisationId: f.s.acme.organisationId,
    type,
    version: 1,
    payload,
    attempts: 1,
    maxAttempts: 3,
    createdAt: new Date(),
    runAfter: new Date(),
  });
  const setup = (client = api) =>
    createPushSetupHandler({
      api: client,
      keyring: f.keyring,
      connectors: [fixture!, listener],
      installMode: 'hosted',
    });
  const sub = () => f.row('push_subscriptions', { connection_id: c });
  const conn = () => f.row('connections', { connection_id: c });

  describe('webhooks', () => {
    it('subscribes with <public address>/v1/connector-push/<token> and records the subscription', async () => {
      await setup()(job('connection.push-setup', { connectionId: c }));
      const [subscription] = testFixture.subscriptions(token);
      expect(subscription?.callbackUrl).toMatch(
        /^https:\/\/ce\.example\.org\/v1\/connector-push\/[A-Za-z0-9_-]{43}$/,
      );
      const pushToken = subscription!.callbackUrl.split('/').at(-1)!;
      const row = await sub();
      expect(row).toMatchObject({
        token_hash: createHash('sha256').update(pushToken).digest('hex'),
        provider_subscription_id: subscription!.subscriptionId,
        expires_at: expect.any(Date),
        sealed_secret: expect.objectContaining({ keyVersion: 1 }),
      });
      expect(JSON.stringify(row)).not.toContain('generated-push-secret');
      expect(await conn()).toMatchObject({ push_active: true, push_setup_pending: false });
    });

    it('renews a subscription that is about to expire, keeping its address', async () => {
      await setup()(job('connection.push-setup', { connectionId: c }));
      const before = await sub();
      await f.su(
        `UPDATE push_subscriptions SET expires_at = now() + interval '2 hours' WHERE connection_id = $1`,
        [c],
      );
      await setup()(job('connection.push-setup', { connectionId: c }));
      expect(testFixture.calls(token)).toContain(`renew:${before!.provider_subscription_id}`);
      expect(testFixture.subscriptions(token)).toHaveLength(1);
      const after = await sub();
      expect(after!.token_hash).toBe(before!.token_hash);
      expect((after!.expires_at as Date).getTime()).toBeGreaterThan(Date.now() + 86_400_000);
    });

    it('does not subscribe without a public address (or on *.localhost); push stays off', async () => {
      const local = await u8Api({ callbackBase: null, garage: false });
      try {
        const localApi = createIngestionApiClient({
          apiUrl: local.apiUrl,
          systemToken: SYSTEM_TOKENS.worker,
          host: 'api',
        });
        const id = await local.connect('acme', token);
        await createPushSetupHandler({
          api: localApi,
          keyring: local.keyring,
          connectors: [fixture!],
          installMode: 'hosted',
        })({
          ...job('connection.push-setup', { connectionId: id }),
          organisationId: local.s.acme.organisationId,
        });
        expect(testFixture.calls(token)).not.toContain('subscribe');
        expect(await local.row('connections', { connection_id: id })).toMatchObject({
          push_active: false,
        });
      } finally {
        await local.close();
      }
    });

    it('a subscribe failure turns push off and leaves health untouched', async () => {
      testFixture.setScript(token, { subscribeError: 'unavailable' });
      await expect(
        setup()(job('connection.push-setup', { connectionId: c })),
      ).resolves.toBeUndefined();
      expect(await conn()).toMatchObject({
        push_active: false,
        health: 'waiting-first-sync',
        consecutive_failures: 0,
      });
      expect(await sub()).toBeUndefined();
    });
  });

  describe('listeners', () => {
    it('runs a stretch, refuses a second job for the same connection meanwhile, and asks for the next stretch', async () => {
      const lt = `lt-${randomUUID()}`;
      const id = await f.connect('acme', lt, { kindId: LISTEN_KIND });
      testFixture.setScript(lt, { listenChanges: 2 });
      const handler = createListenHandler({
        api,
        keyring: f.keyring,
        connectors: [listener],
        installMode: 'hosted',
        stretchMs: 400,
      });
      const first = handler(job('connection.listen', { connectionId: id }));
      await expect.poll(() => testFixture.listening(lt), { timeout: 5_000 }).toBe(1);
      await handler(job('connection.listen', { connectionId: id }));
      expect(testFixture.listening(lt)).toBe(1);
      await first;
      expect(testFixture.listening(lt)).toBe(0);
      expect(testFixture.calls(lt).filter((x) => x === 'listen')).toHaveLength(1);
      // Its two changes merged into one sync request (the run guard), and the next stretch is queued.
      expect((await f.jobs('connection.sync')).map((j) => j.payload)).toEqual([
        { connectionId: id, trigger: 'push' },
      ]);
      expect((await f.jobs('connection.listen')).map((j) => j.payload)).toEqual([
        { connectionId: id },
      ]);
      expect(await f.row('push_subscriptions', { connection_id: id })).toMatchObject({
        listener_until: null,
      });
    });
  });

  describe('removal', () => {
    it('`remove` unsubscribes while the credentials still exist, then reports removed', async () => {
      await setup()(job('connection.push-setup', { connectionId: c }));
      const [subscription] = testFixture.subscriptions(token);
      await f.su(`UPDATE connections SET state = 'removed' WHERE connection_id = $1`, [c]);
      await setup()(job('connection.push-setup', { connectionId: c, remove: true }));
      expect(testFixture.calls(token)).toContain(`unsubscribe:${subscription!.subscriptionId}`);
      expect(testFixture.subscriptions(token)[0]?.active).toBe(false);
      expect(await sub()).toBeUndefined();
      expect(await conn()).toMatchObject({ sealed_credentials: null, push_active: false });
      expect((await f.jobs('source.remove-content')).map((j) => j.payload)).toEqual([
        { connectionId: c },
      ]);
    });
  });
});
