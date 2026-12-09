import { createHash, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { sealedToJson, sealKey } from '@ce/db/ai-key-seal';
import { testFixture } from '@ce/connectors/test-fixture/index';
import { u8Api, type U8Api } from './harness.ts';

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const SCOPES = [
  { scopeId: 'channel:C0CHOSEN01', kind: 'channel', label: 'Generated chosen channel' },
];
const upsert = (n: number, scopeId = 'channel:C0CHOSEN01') => ({
  type: 'upsert',
  externalId: `thread:C0CHOSEN01:17652708${String(n).padStart(2, '0')}.000000`,
  scopeId,
});
const many = (from: number, count: number) =>
  Array.from({ length: count }, (_, i) => ({
    type: 'upsert',
    externalId: `doc-${from + i}`,
    scopeId: 'channel:C0CHOSEN01',
  }));

type Value = { value: number; labels: Record<string, string | number> };
const counted = async (f: U8Api, name: string, labels: Record<string, string>) =>
  (((await f.metrics.registry.getSingleMetric(name)?.get())?.values ?? []) as Value[])
    .filter((v) => Object.entries(labels).every(([k, x]) => v.labels[k] === x))
    .reduce((s, v) => s + v.value, 0);

/** U12 BR5.7, NFR5.31, NFR5.6: the changes a push carries, stored and applied by the next run. */
describe('push changes in U8', () => {
  let f: U8Api;

  beforeAll(async () => {
    f = await u8Api();
  });
  afterAll(() => f.close());
  beforeEach(async () => {
    await f.resetIngestion();
    await f.su(`DELETE FROM push_pending_changes`);
    await f.kind();
    testFixture.reset();
  });

  async function subscribed() {
    const id = await f.connection('acme', { scopes: SCOPES });
    const token = randomBytes(32).toString('base64url');
    const sealed = sealedToJson(
      sealKey(f.keyring, 'generated-secret', {
        organisationId: f.s.acme.organisationId,
        credentialId: `push:${id}`,
      }),
    );
    await f.su(
      `INSERT INTO push_subscriptions (connection_id, organisation_id, token_hash, provider_subscription_id, sealed_secret)
       VALUES ($1, $2, $3, 'sub-1', $4)`,
      [id, f.s.acme.organisationId, sha256(token), JSON.stringify(sealed)],
    );
    return { id, token };
  }
  const push = (token: string, changes?: unknown, ip = '203.0.113.7') =>
    f.call({
      method: 'POST',
      url: `/v1/connector-push/${token}`,
      host: 'localhost',
      payload: '{"generated":true}',
      headers: {
        'content-type': 'application/json',
        'x-forwarded-for': ip,
        'x-test-signature': 'generated-secret',
        ...(changes === undefined ? {} : { 'x-test-changes': JSON.stringify(changes) }),
      },
    });
  const pending = async (id: string) =>
    (
      await f.su(
        `SELECT external_id, change_type, scope_id FROM push_pending_changes WHERE connection_id = $1 ORDER BY received_at, external_id`,
        [id],
      )
    ).rows;
  const org = () => f.s.acme.organisationId;
  const OK = {
    documentsSeen: 0,
    documentsFetched: 0,
    documentsChanged: 0,
    documentsSkipped: 0,
    failure: null,
    continue: false,
  };

  describe('intake', () => {
    it('stores the changes in chosen channels with the sync request, and drops the rest', async () => {
      const { id, token } = await subscribed();
      const res = await push(token, [upsert(1), upsert(2, 'channel:C0NOTCHOSEN')]);
      expect(res.statusCode).toBe(202);
      expect(await pending(id)).toEqual([
        {
          external_id: upsert(1).externalId,
          change_type: 'upsert',
          scope_id: 'channel:C0CHOSEN01',
        },
      ]);
      expect((await f.jobs('connection.sync')).map((j) => j.payload)).toEqual([
        { connectionId: id, trigger: 'push' },
      ]);
    });

    it('stores changes even when a sync is already queued or running', async () => {
      const { id, token } = await subscribed();
      await push(token, [upsert(1)]);
      await f.su(
        `UPDATE connections SET sync_running_until = now() + interval '5 minutes' WHERE connection_id = $1`,
        [id],
      );
      await push(token, [upsert(2)]);
      expect((await pending(id)).map((r) => r.external_id)).toEqual([
        upsert(1).externalId,
        upsert(2).externalId,
      ]);
      expect(await f.jobs('connection.sync')).toHaveLength(1);
    });

    it('the 1,001st drops the oldest and is counted', async () => {
      const { id, token } = await subscribed();
      const before = await counted(f, 'ingestion_push_changes_dropped_total', {
        kind: 'test-fixture',
      });
      for (let i = 0; i < 10; i += 1) await push(token, many(i * 100, 100));
      expect(
        await counted(f, 'ingestion_push_changes_dropped_total', { kind: 'test-fixture' }),
      ).toBe(before);
      await push(token, many(1_000, 1));
      expect(await pending(id)).toHaveLength(1_000);
      expect(
        await counted(f, 'ingestion_push_changes_dropped_total', { kind: 'test-fixture' }),
      ).toBe(before + 1);
    });

    it('a push with no changes reads and writes no row; a connector giving bad changes stores none', async () => {
      const { id, token } = await subscribed();
      expect((await push(token)).statusCode).toBe(202);
      expect((await push(token, many(0, 101))).statusCode).toBe(202);
      expect((await push(token, [{ type: 'upsert', externalId: 'x' }])).statusCode).toBe(202);
      expect(await pending(id)).toEqual([]);
      expect((await f.jobs('connection.sync')).map((j) => j.payload)).toEqual([
        { connectionId: id, trigger: 'push' },
      ]);
    });
  });

  describe('limits', () => {
    it('a manual kind’s token gets 600 a minute, the 601st is 429 and counted as rate-limited', async () => {
      testFixture.setPushSetup('manual');
      const { token } = await subscribed();
      f.clock.now = new Date('2026-12-09T10:00:05.000Z');
      const before = await counted(f, 'ingestion_push_rejected_total', {
        kind: 'test-fixture',
        reason: 'rate-limited',
      });
      for (let i = 0; i < 600; i += 1)
        expect((await push(token, undefined, `203.0.113.${i % 200}`)).statusCode).toBe(202);
      const last = await push(token, undefined, '203.0.113.250');
      expect(last.statusCode).toBe(429);
      expect(Number(last.headers['retry-after'])).toBeGreaterThan(0);
      expect(
        await counted(f, 'ingestion_push_rejected_total', {
          kind: 'test-fixture',
          reason: 'rate-limited',
        }),
      ).toBe(before + 1);
    });

    it('an api kind’s token still gets 60 a minute', async () => {
      const { token } = await subscribed();
      f.clock.now = new Date('2026-12-09T10:02:05.000Z');
      for (let i = 0; i < 60; i += 1) expect((await push(token)).statusCode).toBe(202);
      expect((await push(token)).statusCode).toBe(429);
    });
  });

  describe('start and finish', () => {
    it('start carries the rows received before the claim; a finish without failure clears exactly those', async () => {
      const { id, token } = await subscribed();
      f.clock.now = new Date('2026-12-09T11:00:00.000Z');
      await push(token, [
        upsert(1),
        { type: 'delete', externalId: upsert(2).externalId, scopeId: 'channel:C0CHOSEN01' },
      ]);
      f.clock.now = new Date('2026-12-09T11:00:10.000Z');
      const start = await f.ingestion.sync.start(org(), id, 'push');
      expect(start).toMatchObject({
        action: 'run',
        pushChangesUpTo: '2026-12-09T11:00:10.000Z',
        // Same arrival time: ordered by external id.
        pushChanges: [
          { type: 'upsert', externalId: upsert(1).externalId, scopeId: 'channel:C0CHOSEN01' },
          { type: 'delete', externalId: upsert(2).externalId, scopeId: 'channel:C0CHOSEN01' },
        ],
      });
      // A push during the run: upsert(1) is replaced after the claim and must survive.
      f.clock.now = new Date('2026-12-09T11:00:20.000Z');
      await push(token, [upsert(1)]);
      if (start.action !== 'run') throw new Error('expected a run');
      await f.ingestion.sync.finish(org(), start.syncRunId, {
        ...OK,
        pushChangesUpTo: start.pushChangesUpTo,
      });
      expect((await pending(id)).map((r) => r.external_id)).toEqual([upsert(1).externalId]);
    });

    it('a failed run leaves the rows', async () => {
      const { id, token } = await subscribed();
      f.clock.now = new Date('2026-12-09T12:00:00.000Z');
      await push(token, [upsert(1)]);
      const start = await f.ingestion.sync.start(org(), id, 'push');
      if (start.action !== 'run') throw new Error('expected a run');
      await f.ingestion.sync.finish(org(), start.syncRunId, {
        ...OK,
        failure: { kind: 'passing', code: 'unavailable', message: 'Generated failure.' },
        pushChangesUpTo: start.pushChangesUpTo,
      });
      expect(await pending(id)).toHaveLength(1);
    });

    it('a connection with no pending rows starts as before', async () => {
      const { id } = await subscribed();
      const start = await f.ingestion.sync.start(org(), id, 'scheduled');
      expect(start.action).toBe('run');
      expect(start).not.toHaveProperty('pushChanges');
    });
  });
});
