import { randomUUID } from 'node:crypto';
import { Registry } from 'prom-client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadRegistry } from '@ce/connectors/registry';
import { testFixture } from '@ce/connectors/test-fixture/index';
import { createIngestionApiClient } from '../../../worker/src/ingestion/api-client.ts';
import { createSyncHandler } from '../../../worker/src/ingestion/sync-handler.ts';
import { createWorkerIngestionMetrics } from '../../../worker/src/metrics.ts';
import { hashText } from '../../src/ingestion/content-hash.ts';
import { createRunner } from '../../src/jobs/runner.ts';
import { withOrganisation } from '../../src/db/with-organisation.ts';
import { multipart, u8Api, SYSTEM_TOKENS, type U8Api } from './harness.ts';

const MARKER = 'U8-PLANTED-MARKER-7f3a';

/**
 * AC6.5.3, NFR6.1 (security design, Content in logs): a full sync, a failed sync, an upload, an
 * unreadable upload and a dead-lettered job, all of documents holding a planted marker, leave it
 * in no log line, metric or dead letter.
 */
describe('no content in logs, metrics or dead letters', () => {
  let f: U8Api;
  let contributor: { id: string; cookie: string };
  const workerLogs: string[] = [];
  const workerRegistry = new Registry();
  const workerMetrics = createWorkerIngestionMetrics(workerRegistry);

  beforeAll(async () => {
    f = await u8Api();
    contributor = await f.personCookie('acme', 'Contributor');
  });
  afterAll(() => f.close());
  beforeEach(async () => {
    await f.resetIngestion();
    await f.setPolicy('acme', 'keep-raw-admin-only');
  });

  const org = () => f.s.acme.organisationId;
  const api = () =>
    createIngestionApiClient({ apiUrl: f.apiUrl, systemToken: SYSTEM_TOKENS.worker, host: 'api' });
  const handler = (apiClient = api()) =>
    createSyncHandler({
      api: apiClient,
      store: f.store,
      keyring: f.keyring,
      connectors: loadRegistry({ testFlag: true }).available,
      installMode: 'hosted',
      log: (line) => void workerLogs.push(JSON.stringify(line)),
      metrics: workerMetrics,
    });
  const syncJob = (connectionId: string) => ({
    jobId: `connection.sync/${randomUUID()}`,
    organisationId: org(),
    type: 'connection.sync',
    version: 1,
    payload: { connectionId, trigger: 'scheduled' },
    attempts: 1,
    maxAttempts: 3,
    createdAt: new Date(),
    runAfter: new Date(),
  });
  const planted = (token: string) =>
    testFixture.script(token, {}, [
      {
        doc: {
          externalId: `doc-${MARKER}`,
          kind: 'document',
          title: `Title ${MARKER}`,
          url: `https://source.example/${MARKER}`,
          author: `Author ${MARKER}`,
          sourceTimestamp: '2026-11-30T10:00:00.000Z',
          text: `Text with ${MARKER} inside.\n\nA second paragraph ${MARKER}.`,
        },
      },
    ]);
  async function expectClean() {
    const text = [
      ...f.logs,
      ...workerLogs,
      await f.metrics.registry.metrics(),
      await workerRegistry.metrics(),
    ].join('\n');
    expect(text).not.toContain(MARKER);
  }

  it('a full sync', async () => {
    const token = `tok-${randomUUID()}`;
    planted(token);
    const id = await f.connect('acme', token);
    await handler()(syncJob(id));
    expect((await f.row('connections', { connection_id: id }))?.health).toBe('ok');
    await expectClean();
  });

  it('a failed sync', async () => {
    const token = `tok-${randomUUID()}`;
    planted(token);
    testFixture.setScript(token, {
      listError: { code: 'unavailable', message: `Provider said ${MARKER}` },
    });
    const id = await f.connect('acme', token);
    await handler()(syncJob(id));
    const conn = await f.row('connections', { connection_id: id });
    expect(String(conn?.last_error_message)).not.toContain(MARKER);
    await expectClean();
  });

  async function upload(filename: string) {
    const body = multipart(filename, `Uploaded ${MARKER} text.`);
    const res = await f.call({
      method: 'POST',
      url: '/v1/uploads',
      cookie: contributor.cookie,
      payload: body.payload,
      headers: { 'content-type': body.contentType, 'idempotency-key': randomUUID() },
    });
    expect(res.statusCode).toBe(202);
    return res.json().sourceDocumentId as string;
  }
  const internal = (method: 'GET' | 'POST', url: string, body?: object) =>
    f.call({
      method,
      url,
      host: 'api',
      token: SYSTEM_TOKENS.worker,
      headers: { 'x-organisation-id': org() },
      ...(body ? { body } : {}),
    });

  it('an upload, read and stored', async () => {
    const id = await upload(`${MARKER}.txt`);
    const task = (await internal('GET', `/internal/ingestion/uploads/${id}`)).json();
    expect(task.action).toBe('run');
    const hashed = hashText(`Uploaded ${MARKER} text.`)!;
    await f.store.forOrganisation(org()).put(task.textKey, hashed.text);
    const res = await internal('POST', `/internal/ingestion/uploads/${id}/result`, {
      outcome: 'readable',
      contentHash: hashed.hash,
      textKey: task.textKey,
      excerptIndex: hashed.index,
      textLength: hashed.length,
    });
    expect(res.statusCode).toBe(200);
    await expectClean();
  });

  it('an unreadable upload', async () => {
    const id = await upload(`${MARKER}-unreadable.txt`);
    const res = await internal('POST', `/internal/ingestion/uploads/${id}/result`, {
      outcome: 'unreadable',
      reason: 'damaged',
    });
    expect(res.statusCode).toBe(200);
    await expectClean();
  });

  it('a dead-lettered sync job', async () => {
    const token = `tok-${randomUUID()}`;
    planted(token);
    const id = await f.connect('acme', token);
    await withOrganisation(f.db, org(), (trx) =>
      f.queue.enqueue(trx, 'connection.sync', { connectionId: id, trigger: 'scheduled' }),
    );
    // The api cannot be reached: every attempt fails, and the job is dead-lettered at once.
    const unreachable = createIngestionApiClient({
      apiUrl: 'http://127.0.0.1:9',
      systemToken: SYSTEM_TOKENS.worker,
    });
    const failing = handler(unreachable);
    const runner = createRunner({
      queue: f.queue,
      handlers: {
        'connection.sync': async (job) => {
          try {
            await failing(job);
          } catch (error) {
            throw Object.assign(error as Error, { retryable: false });
          }
        },
      },
      metrics: { attempts: { inc: () => undefined } },
      pollIntervalMs: 50,
    });
    runner.start();
    try {
      await expect
        .poll(
          async () =>
            (
              await f.su(
                `SELECT count(*)::int AS n FROM pgboss.job WHERE name = 'connection.sync.dead'`,
              )
            ).rows[0]?.n,
          { timeout: 15_000 },
        )
        .toBeGreaterThan(0);
    } finally {
      await runner.stop();
    }
    const dead = await f.su(
      `SELECT data::text AS data, output::text AS output FROM pgboss.job WHERE name LIKE 'connection.sync%'`,
    );
    expect(JSON.stringify(dead.rows)).not.toContain(MARKER);
    await expectClean();
  });
});
