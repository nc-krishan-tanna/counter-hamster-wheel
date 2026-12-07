import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { sealedToJson, sealKey } from '@ce/db/ai-key-seal';
import { TEST_FIXTURE_KIND } from '@ce/connectors/test-fixture/index';
import { startIngestionScheduler } from '../../src/ingestion/index.ts';
import type { Job } from '../../src/jobs/job-queue.ts';
import type { FinishBody } from '../../src/ingestion/wire.ts';
import { multipart, u8Api, SYSTEM_TOKENS, type U8Api } from './harness.ts';

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

type Value = { value: number; labels: Record<string, string | number>; metricName?: string };

/** Reads one metric's samples, filtered by labels (and by `_count` etc. for histograms). */
async function metric(f: U8Api, name: string, labels: Record<string, string> = {}, suffix = '') {
  const values = ((await f.metrics.registry.getSingleMetric(name)?.get())?.values ?? []) as Value[];
  return values
    .filter((v) => !suffix || v.metricName?.endsWith(suffix))
    .filter((v) => Object.entries(labels).every(([k, x]) => v.labels[k] === x))
    .reduce((s, v) => s + v.value, 0);
}

/** Observability design, api's metrics: each moves on its event, labels from fixed sets only. */
describe('U8 api metrics', () => {
  let f: U8Api;
  let contributor: { id: string; cookie: string };

  beforeAll(async () => {
    f = await u8Api();
    contributor = await f.personCookie('acme', 'Contributor');
  });
  afterAll(() => f.close());
  beforeEach(async () => {
    await f.resetIngestion();
    await f.kind();
    f.clock.now = new Date();
  });

  const org = () => f.s.acme.organisationId;

  it('ingestion_connections, ingestion_connection_failed_seconds and ingestion_push_active are read at scrape', async () => {
    await f.connection('acme', { health: 'ok' });
    const failed = await f.connection('acme', {
      health: 'failed',
      failureKind: 'access',
      failedSince: new Date(Date.now() - 2 * 3_600_000),
    });
    await f.su(`UPDATE connections SET push_active = true WHERE connection_id = $1`, [failed]);
    expect(
      await metric(f, 'ingestion_connections', { kind: TEST_FIXTURE_KIND, health: 'ok' }),
    ).toBe(1);
    expect(
      await metric(f, 'ingestion_connections', { kind: TEST_FIXTURE_KIND, health: 'failed' }),
    ).toBe(1);
    expect(
      await metric(f, 'ingestion_connection_failed_seconds', { kind: TEST_FIXTURE_KIND }),
    ).toBeGreaterThanOrEqual(7_100);
    expect(await metric(f, 'ingestion_push_active', { kind: TEST_FIXTURE_KIND })).toBe(1);
  });

  describe('push', () => {
    async function subscribed() {
      const id = await f.connection('acme');
      const token = randomBytes(32).toString('base64url');
      const sealed = sealedToJson(
        sealKey(f.keyring, 'generated-secret', {
          organisationId: org(),
          credentialId: `push:${id}`,
        }),
      );
      await f.su(
        `INSERT INTO push_subscriptions (connection_id, organisation_id, token_hash, provider_subscription_id, sealed_secret)
         VALUES ($1, $2, $3, 'sub-1', $4)`,
        [id, org(), sha256(token), JSON.stringify(sealed)],
      );
      return token;
    }
    const push = (token: string, signature?: string) =>
      f.call({
        method: 'POST',
        url: `/v1/connector-push/${token}`,
        host: 'localhost',
        payload: '{}',
        headers: {
          'content-type': 'application/json',
          'x-forwarded-for': `203.0.113.${Math.floor(Math.random() * 200)}`,
          ...(signature ? { 'x-test-signature': signature } : {}),
        },
      });

    it('counts received and rejected pushes by kind and reason, and times push to job', async () => {
      const token = await subscribed();
      const received = await metric(f, 'ingestion_push_received_total', {
        kind: TEST_FIXTURE_KIND,
      });
      const timed = await metric(
        f,
        'ingestion_push_to_job_seconds',
        { kind: TEST_FIXTURE_KIND },
        '_count',
      );
      const bad = await metric(f, 'ingestion_push_rejected_total', {
        kind: TEST_FIXTURE_KIND,
        reason: 'bad-signature',
      });
      const unknown = await metric(f, 'ingestion_push_rejected_total', {
        kind: 'unknown',
        reason: 'unknown-token',
      });
      expect((await push(token, 'generated-secret')).statusCode).toBe(202);
      expect((await push(token, 'wrong')).statusCode).toBe(401);
      expect((await push(randomBytes(32).toString('base64url'))).statusCode).toBe(202);
      expect(await metric(f, 'ingestion_push_received_total', { kind: TEST_FIXTURE_KIND })).toBe(
        received + 1,
      );
      expect(
        await metric(f, 'ingestion_push_to_job_seconds', { kind: TEST_FIXTURE_KIND }, '_count'),
      ).toBe(timed + 1);
      expect(
        await metric(f, 'ingestion_push_rejected_total', {
          kind: TEST_FIXTURE_KIND,
          reason: 'bad-signature',
        }),
      ).toBe(bad + 1);
      expect(
        await metric(f, 'ingestion_push_rejected_total', {
          kind: 'unknown',
          reason: 'unknown-token',
        }),
      ).toBe(unknown + 1);
    });
  });

  it('ingestion_breaker_open follows the breaker; transitions count open and closed', async () => {
    const ids = await Promise.all(
      Array.from({ length: 20 }, () => f.connect('acme', `t-${randomUUID()}`)),
    );
    const opened = await metric(f, 'ingestion_breaker_transitions_total', {
      kind: TEST_FIXTURE_KIND,
      to: 'open',
    });
    const fail: FinishBody = {
      documentsSeen: 0,
      documentsFetched: 0,
      documentsChanged: 0,
      documentsSkipped: 0,
      failure: { kind: 'passing', code: 'unavailable', message: 'unavailable' },
      continue: false,
    };
    for (const id of ids) {
      const start = await f.ingestion.sync.start(org(), id, 'scheduled');
      if (start.action === 'run') await f.ingestion.sync.finish(org(), start.syncRunId, fail);
    }
    expect(
      await metric(f, 'ingestion_breaker_transitions_total', {
        kind: TEST_FIXTURE_KIND,
        to: 'open',
      }),
    ).toBe(opened + 1);
    expect(await metric(f, 'ingestion_breaker_open', { kind: TEST_FIXTURE_KIND })).toBe(1);
    const closed = await metric(f, 'ingestion_breaker_transitions_total', {
      kind: TEST_FIXTURE_KIND,
      to: 'closed',
    });
    await f.su(`UPDATE connector_kind_breakers SET open_until = now() - interval '1 minute'`);
    expect(await metric(f, 'ingestion_breaker_open', { kind: TEST_FIXTURE_KIND })).toBe(0);
    expect(
      await metric(f, 'ingestion_breaker_transitions_total', {
        kind: TEST_FIXTURE_KIND,
        to: 'closed',
      }),
    ).toBe(closed + 1);
  });

  it('ingestion_uploads_total counts intake outcomes', async () => {
    const send = (filename: string, bytes: Buffer | string) => {
      const body = multipart(filename, bytes);
      return f.call({
        method: 'POST',
        url: '/v1/uploads',
        cookie: contributor.cookie,
        payload: body.payload,
        headers: { 'content-type': body.contentType, 'idempotency-key': randomUUID() },
      });
    };
    const before = {
      accepted: await metric(f, 'ingestion_uploads_total', { outcome: 'accepted' }),
      empty: await metric(f, 'ingestion_uploads_total', { outcome: 'empty' }),
      wrong: await metric(f, 'ingestion_uploads_total', { outcome: 'unsupported-type' }),
    };
    expect((await send('a.txt', 'Generated text.')).statusCode).toBe(202);
    expect((await send('b.txt', '')).statusCode).toBe(422);
    expect((await send('c.bin', Buffer.from([0x00, 0x01, 0x02, 0x03]))).statusCode).toBe(422);
    expect(await metric(f, 'ingestion_uploads_total', { outcome: 'accepted' })).toBe(
      before.accepted + 1,
    );
    expect(await metric(f, 'ingestion_uploads_total', { outcome: 'empty' })).toBe(before.empty + 1);
    expect(await metric(f, 'ingestion_uploads_total', { outcome: 'unsupported-type' })).toBe(
      before.wrong + 1,
    );
  });

  it('ingestion_objects_deleted_total counts objects removed by a job', async () => {
    const conn = await f.connection('acme');
    const doc = await f.document('acme', conn);
    const rawRef = `${org()}/docs/${doc}/1/raw`;
    await f.store.forOrganisation(org()).put(rawRef, 'Generated raw.');
    await f.docVersion('acme', doc, { n: 1, hash: 'c'.repeat(64), rawRef, textRef: null });
    const before = await metric(f, 'ingestion_objects_deleted_total', { job: 'source.purge-raw' });
    const job: Job = {
      jobId: `source.purge-raw/${randomUUID()}`,
      organisationId: org(),
      type: 'source.purge-raw',
      version: 1,
      payload: {},
      attempts: 1,
      maxAttempts: 3,
      createdAt: new Date(),
      runAfter: new Date(),
    };
    await f.ingestion.contentJobs['source.purge-raw'](job);
    expect(await metric(f, 'ingestion_objects_deleted_total', { job: 'source.purge-raw' })).toBe(
      before + 1,
    );
  });

  it('a storage error the worker reports counts in api (operation worker)', async () => {
    const upload = await f.document('acme', await f.uploadConnection('acme'), {
      status: 'processing',
      uploadedBy: f.s.acme.ownerId,
      uploadObjectRef: `${org()}/uploads/${randomUUID()}`,
    });
    const before = await metric(f, 'ingestion_storage_errors_total', { operation: 'worker' });
    const res = await f.call({
      method: 'POST',
      url: `/internal/ingestion/uploads/${upload}/result`,
      host: 'api',
      token: SYSTEM_TOKENS.worker,
      headers: { 'x-organisation-id': org() },
      body: { outcome: 'storage-error' },
    });
    expect(res.statusCode).toBe(200);
    expect(await metric(f, 'ingestion_storage_errors_total', { operation: 'worker' })).toBe(
      before + 1,
    );
  });

  it('ingestion_documents and ingestion_object_bytes are set by the hourly tick, not at scrape', async () => {
    const conn = await f.connection('acme');
    const doc = await f.document('acme', conn);
    await f.docVersion('acme', doc, {
      n: 1,
      hash: 'd'.repeat(64),
      textRef: `${org()}/docs/${doc}/1/text`,
    });
    const scheduler = startIngestionScheduler(f.ingestion, {
      runAtStart: false,
      intervalMs: 3_600_000,
    });
    try {
      f.clock.now = new Date(Date.now() + 2 * 3_600_000);
      await scheduler.tick();
    } finally {
      scheduler.stop();
    }
    expect(await metric(f, 'ingestion_documents')).toBeGreaterThanOrEqual(1);
    expect(await metric(f, 'ingestion_object_bytes')).toBeGreaterThan(0);
  });

  it('every ingestion_* label value is from a fixed set: never an id or an organisation', async () => {
    const all = await f.metrics.registry.getMetricsAsJSON();
    const ingestion = all.filter((m) => m.name.startsWith('ingestion_'));
    expect(ingestion.length).toBeGreaterThan(10);
    for (const m of ingestion)
      for (const v of m.values as Value[])
        for (const value of Object.values(v.labels)) {
          expect(String(value), m.name).not.toMatch(UUID);
          expect(String(value).length, m.name).toBeLessThanOrEqual(40);
        }
  });
});

/** The api's own object-store calls count their failures by operation. */
describe('U8 api storage errors', () => {
  let f: U8Api;

  beforeAll(async () => {
    f = await u8Api({ garage: false });
  });
  afterAll(() => f.close());

  it('an upload while the store is down counts ingestion_storage_errors_total{operation="put"}', async () => {
    const owner = await f.ownerCookie('acme');
    const before = await metric(f, 'ingestion_storage_errors_total', { operation: 'put' });
    const body = multipart('a.txt', 'Generated text.');
    const res = await f.call({
      method: 'POST',
      url: '/v1/uploads',
      cookie: owner,
      payload: body.payload,
      headers: { 'content-type': body.contentType, 'idempotency-key': randomUUID() },
    });
    expect(res.statusCode).toBe(503);
    expect(await metric(f, 'ingestion_storage_errors_total', { operation: 'put' })).toBe(
      before + 1,
    );
    expect(await metric(f, 'ingestion_uploads_total', { outcome: 'storage-unavailable' })).toBe(1);
  });
});
