import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { sealedToJson, sealKey } from '@ce/db/ai-key-seal';
import { loadRegistry } from '@ce/connectors/registry';
import { testFixture } from '@ce/connectors/test-fixture/index';
import { createSlackConnector } from '@ce/connectors/slack/index';
import type { Connector } from '@ce/connectors/contract';
import { signEvent } from '../../../connectors/test/slack/helpers.ts';
import { createIngestionApiClient } from '../../../worker/src/ingestion/api-client.ts';
import { createSyncHandler } from '../../../worker/src/ingestion/sync-handler.ts';
import { u8Api, SYSTEM_TOKENS, type U8Api } from './harness.ts';

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const CHANNEL = 'C0GENERAL1';
const TS = '1765270800.000100';
const SCOPES = [{ scopeId: `channel:${CHANNEL}`, kind: 'channel', label: 'Generated #general' }];

/** U12 R-01, R-06 (NFR1.4, NFR5.6): a Slack event reaches a run within a minute; intake keeps up. */
describe('push latency and limits', () => {
  let f: U8Api;

  beforeAll(async () => {
    f = await u8Api();
  });
  afterAll(() => f.close());
  beforeEach(async () => {
    await f.resetIngestion();
    await f.su(`DELETE FROM push_pending_changes`);
    testFixture.reset();
  });

  /** A connection of `kindId` with an active push whose sealed secret is `secret`. */
  async function subscribed(kindId: string, secret: string) {
    await f.kind(kindId);
    const id = await f.connect('acme', `tok-${randomUUID()}`, { kindId, scopes: SCOPES });
    const token = randomBytes(32).toString('base64url');
    const sealed = sealedToJson(
      sealKey(f.keyring, secret, {
        organisationId: f.s.acme.organisationId,
        credentialId: `push:${id}`,
      }),
    );
    await f.su(
      `INSERT INTO push_subscriptions (connection_id, organisation_id, token_hash, provider_subscription_id, sealed_secret)
       VALUES ($1, $2, $3, 'slack:T0TESTWS1', $4)`,
      [id, f.s.acme.organisationId, sha256(token), JSON.stringify(sealed)],
    );
    return { id, token };
  }
  const slackEvent = (n = 0) =>
    JSON.stringify({
      type: 'event_callback',
      team_id: 'T0TESTWS1',
      event_id: `Ev${n}`,
      event: {
        type: 'message',
        subtype: 'message_deleted',
        channel: CHANNEL,
        hidden: true,
        ts: '1765271000.000300',
        deleted_ts: TS,
        previous_message: { type: 'message', user: 'U0ALICE01', text: 'Generated', ts: TS },
      },
    });
  const post = (token: string, body: string, headers: Record<string, string>, ip = '203.0.113.7') =>
    f.call({
      method: 'POST',
      url: `/v1/connector-push/${token}`,
      host: 'localhost',
      payload: body,
      headers: { ...headers, 'x-forwarded-for': ip },
    });

  it('a signed Slack event queues a sync that starts within 60 seconds and applies the delete (NFR1.4)', async () => {
    const secret = randomBytes(16).toString('hex');
    const { id, token } = await subscribed('slack', secret);
    await f.su(
      `INSERT INTO source_documents (organisation_id, connection_id, external_id, kind, title, source_timestamp, status)
       VALUES ($1, $2, $3, 'message', 'Generated thread', now(), 'active')`,
      [f.s.acme.organisationId, id, `thread:${CHANNEL}:${TS}`],
    );
    const body = slackEvent();
    const res = await post(token, body, signEvent(body, secret));
    expect(res.statusCode).toBe(202);
    // The job is due at once; the worker's runner polls every second.
    const { rows } = await f.su(
      `SELECT EXTRACT(EPOCH FROM (start_after - created_on)) AS wait, data FROM pgboss.job WHERE name = 'connection.sync'`,
    );
    expect(rows).toHaveLength(1);
    expect(Number(rows[0]!.wait)).toBeLessThan(60);

    const slack = createSlackConnector();
    // The push page needs no Slack call for a delete; the listing that follows is stubbed empty.
    const connector: Connector = {
      ...slack,
      listChanges: async () => ({ changes: [], nextCursor: null, hasMore: false }),
    };
    const handler = createSyncHandler({
      api: createIngestionApiClient({
        apiUrl: f.apiUrl,
        systemToken: SYSTEM_TOKENS.worker,
        host: 'api',
      }),
      store: f.store,
      keyring: f.keyring,
      connectors: [connector],
      installMode: 'hosted',
    });
    const pushedAt = Date.now();
    await handler({
      jobId: `connection.sync/${randomUUID()}`,
      organisationId: f.s.acme.organisationId,
      type: 'connection.sync',
      version: 1,
      payload: (rows[0]!.data as { payload: Record<string, unknown> }).payload,
      attempts: 1,
      maxAttempts: 3,
      createdAt: new Date(),
      runAfter: new Date(),
    });
    const run = (await f.su(`SELECT started_at FROM sync_runs WHERE connection_id = $1`, [id]))
      .rows[0];
    expect((run!.started_at as Date).getTime() - pushedAt).toBeLessThan(60_000);
    expect((await f.row('source_documents', { connection_id: id }))?.status).toBe(
      'deleted-at-source',
    );
    expect(
      (await f.su(`SELECT 1 FROM push_pending_changes WHERE connection_id = $1`, [id])).rows,
    ).toEqual([]);
  });

  it('intake for one push with 100 changes stays under 3 seconds (Slack’s delivery window)', async () => {
    testFixture.setPushSetup('manual');
    const { id, token } = await subscribed('test-fixture', 'generated-secret');
    const changes = Array.from({ length: 100 }, (_, i) => ({
      type: 'upsert',
      externalId: `thread:${CHANNEL}:17652708${String(i).padStart(2, '0')}.000100`,
      scopeId: `channel:${CHANNEL}`,
    }));
    const started = performance.now();
    const res = await post(token, '{"generated":true}', {
      'content-type': 'application/json',
      'x-test-signature': 'generated-secret',
      'x-test-changes': JSON.stringify(changes),
    });
    expect(performance.now() - started).toBeLessThan(3_000);
    expect(res.statusCode).toBe(202);
    expect(
      (
        await f.su(`SELECT count(*)::int AS n FROM push_pending_changes WHERE connection_id = $1`, [
          id,
        ])
      ).rows[0]!.n,
    ).toBe(100);
  });

  it('the 600th Slack event in a minute from one address passes both limits', async () => {
    const secret = randomBytes(16).toString('hex');
    const { token } = await subscribed('slack', secret);
    f.clock.now = new Date('2026-12-09T10:30:00.000Z');
    const statuses = new Map<number, number>();
    for (let i = 1; i <= 600; i += 1) {
      const body = slackEvent(i);
      const status = (await post(token, body, signEvent(body, secret))).statusCode;
      statuses.set(status, (statuses.get(status) ?? 0) + 1);
    }
    expect(Object.fromEntries(statuses)).toEqual({ 202: 600 });
    expect(
      loadRegistry({ testFlag: true }).available.find((c) => c.manifest.kindId === 'slack')
        ?.manifest.pushSetup,
    ).toBe('manual');
  });
});
