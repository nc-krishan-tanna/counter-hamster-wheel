import { randomUUID } from 'node:crypto';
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

/** U11 NFR5.24: the worker hands back the push token with failed and renewed reports. */
describe('connection.push-setup reports the pending push token', () => {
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

  const setup = () =>
    createPushSetupHandler({
      api,
      keyring: f.keyring,
      connectors: [fixture],
      installMode: 'hosted',
      log: () => undefined,
    })({
      jobId: `connection.push-setup/${randomUUID()}`,
      organisationId: f.s.acme.organisationId,
      type: 'connection.push-setup',
      version: 1,
      payload: { connectionId: c },
      attempts: 1,
      maxAttempts: 3,
      createdAt: new Date(),
      runAfter: new Date(),
    } satisfies Job);
  const sub = () => f.row('push_subscriptions', { connection_id: c });

  it('a failed first subscribe leaves no row', async () => {
    testFixture.setScript(token, { subscribeError: 'unavailable' });
    await setup();
    expect(await sub()).toBeUndefined();
  });

  it('a renewal clears its pending token and keeps the active one', async () => {
    testFixture.setScript(token, { pushSecret: 'generated-secret' });
    await setup();
    const active = (await sub())!.token_hash;
    await f.su(
      `UPDATE push_subscriptions SET expires_at = now() + interval '2 hours' WHERE connection_id = $1`,
      [c],
    );
    await setup();
    expect(testFixture.calls(token).at(-1)).toMatch(/^renew:/);
    expect(await sub()).toMatchObject({ token_hash: active, pending_token_hash: null });
  });

  it('a failed renewal fallback clears its pending token and keeps the dead-id row', async () => {
    testFixture.setScript(token, { pushSecret: 'generated-secret' });
    await setup();
    const before = await sub();
    await f.su(
      `UPDATE push_subscriptions SET expires_at = now() + interval '2 hours' WHERE connection_id = $1`,
      [c],
    );
    testFixture.setScript(token, { renewError: 'not-supported', subscribeError: 'unavailable' });
    await setup();
    expect(await sub()).toMatchObject({
      token_hash: before!.token_hash,
      provider_subscription_id: before!.provider_subscription_id,
      pending_token_hash: null,
    });
  });
});
