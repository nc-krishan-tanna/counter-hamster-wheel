import { randomUUID } from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Registry } from 'prom-client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Job } from '@ce/api/jobs/job-queue';
import { createObjectStore } from '@ce/api/ingestion/object-store';
import { loadRegistry } from '@ce/connectors/registry';
import { testFixture, TEST_FIXTURE_KIND } from '@ce/connectors/test-fixture/index';
import {
  multipart,
  u8Api,
  SYSTEM_TOKENS,
  type U8Api,
} from '../../../api/test/ingestion/harness.ts';
import { createIngestionApiClient } from '../../src/ingestion/api-client.ts';
import { createSyncHandler } from '../../src/ingestion/sync-handler.ts';
import { createUploadHandler } from '../../src/ingestion/upload-handler.ts';
import { createWorkerIngestionMetrics } from '../../src/metrics.ts';

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
/** A stand-in for `ce-extract`: `UNREADABLE:<reason>` is unreadable, anything else is its text. */
const STUB = `
const fs = require('node:fs');
const [input, output] = process.argv.slice(2);
const s = fs.readFileSync(input).toString('utf8');
const answer = s.startsWith('UNREADABLE:') ? { ok: false, reason: s.slice(11).trim() } : { ok: true, text: s };
fs.writeFileSync(output, JSON.stringify(answer) + '\\n', { flag: 'wx' });
`;

type Value = { value: number; labels: Record<string, string | number>; metricName?: string };

/** Observability design, the worker's metrics: each moves on its event, labels from fixed sets. */
describe('U8 worker metrics', () => {
  let f: U8Api;
  let contributor: { id: string; cookie: string };
  let registry: Registry;
  let metrics: ReturnType<typeof createWorkerIngestionMetrics>;
  let stubDir: string;
  let stub: string;

  beforeAll(async () => {
    f = await u8Api();
    contributor = await f.personCookie('acme', 'Contributor');
    stubDir = mkdtempSync(join(tmpdir(), 'ce-extract-stub-'));
    stub = join(stubDir, 'ce-extract');
    await writeFile(stub, `#!${process.execPath}\n${STUB}`);
    chmodSync(stub, 0o755);
  });
  afterAll(async () => {
    rmSync(stubDir, { recursive: true, force: true });
    await f.close();
  });
  beforeEach(async () => {
    await f.resetIngestion();
    await f.setPolicy('acme', 'keep-raw-admin-only');
    registry = new Registry();
    metrics = createWorkerIngestionMetrics(registry);
  });

  const org = () => f.s.acme.organisationId;
  const api = () =>
    createIngestionApiClient({ apiUrl: f.apiUrl, systemToken: SYSTEM_TOKENS.worker, host: 'api' });
  const value = async (name: string, labels: Record<string, string> = {}, suffix = '') => {
    const values = ((await registry.getSingleMetric(name)?.get())?.values ?? []) as Value[];
    return values
      .filter((v) => !suffix || v.metricName?.endsWith(suffix))
      .filter((v) => Object.entries(labels).every(([k, x]) => v.labels[k] === x))
      .reduce((s, v) => s + v.value, 0);
  };
  const job = (type: string, payload: object): Job => ({
    jobId: `${type}/${randomUUID()}`,
    organisationId: org(),
    type,
    version: 1,
    payload,
    attempts: 1,
    maxAttempts: 3,
    createdAt: new Date(),
    runAfter: new Date(),
  });
  const sync = (store = f.store) =>
    createSyncHandler({
      api: api(),
      store,
      keyring: f.keyring,
      connectors: loadRegistry({ testFlag: true }).available,
      installMode: 'hosted',
      metrics,
    });
  const kind = { kind: TEST_FIXTURE_KIND };

  it('a sync counts the run, its duration, changed documents, published changes and save-to-job time', async () => {
    const id = await f.connect('acme', `tok-${randomUUID()}`);
    await sync()(job('connection.sync', { connectionId: id, trigger: 'scheduled' }));
    expect(
      await value('ingestion_syncs_total', { ...kind, trigger: 'scheduled', outcome: 'ok' }),
    ).toBe(1);
    expect(await value('ingestion_sync_duration_seconds', kind, '_count')).toBe(1);
    expect(await value('ingestion_documents_changed_total', kind)).toBe(2);
    expect(await value('ingestion_content_changed_published_total', kind)).toBe(2);
    expect(await value('ingestion_save_to_job_seconds', kind, '_count')).toBe(2);
  });

  it('skipped documents count by code, and a failed sync counts as failed', async () => {
    const token = `tok-${randomUUID()}`;
    testFixture.script(token, {}, [
      { externalId: 'gone', doc: { error: 'not-supported' } },
      {
        doc: {
          externalId: 'ok',
          kind: 'document',
          title: 'Generated',
          url: null,
          author: null,
          sourceTimestamp: '2026-11-30T10:00:00.000Z',
          text: 'Generated text.',
        },
      },
    ]);
    const id = await f.connect('acme', token);
    await sync()(job('connection.sync', { connectionId: id, trigger: 'sync-now' }));
    expect(
      await value('ingestion_documents_skipped_total', { ...kind, code: 'not-supported' }),
    ).toBe(1);
    testFixture.setScript(token, { listError: { code: 'unavailable' } });
    await sync()(job('connection.sync', { connectionId: id, trigger: 'sync-now' }));
    expect(
      await value('ingestion_syncs_total', { ...kind, trigger: 'sync-now', outcome: 'failed' }),
    ).toBe(1);
  });

  it('a storage error counts by operation', async () => {
    const down = createObjectStore({
      endpoint: 'http://127.0.0.1:9',
      publicUrl: 'http://127.0.0.1:9',
      region: 'garage',
      bucket: 'context-engine',
      accessKeyId: 'none',
      secretAccessKey: 'none',
    });
    const id = await f.connect('acme', `tok-${randomUUID()}`);
    await sync(down)(job('connection.sync', { connectionId: id, trigger: 'scheduled' }));
    expect(await value('ingestion_storage_errors_total', { operation: 'put' })).toBeGreaterThan(0);
  });

  it('upload.process counts outcomes and times extraction by media type', async () => {
    const upload = async (text: string) => {
      const body = multipart('a.txt', text);
      const res = await f.call({
        method: 'POST',
        url: '/v1/uploads',
        cookie: contributor.cookie,
        payload: body.payload,
        headers: { 'content-type': body.contentType, 'idempotency-key': randomUUID() },
      });
      return res.json().sourceDocumentId as string;
    };
    const handler = createUploadHandler({
      api: api(),
      store: f.store,
      extractBinary: stub,
      metrics,
    });
    await handler(job('upload.process', { sourceDocumentId: await upload('Generated text.') }));
    await handler(
      job('upload.process', { sourceDocumentId: await upload('UNREADABLE:password-protected') }),
    );
    expect(await value('ingestion_uploads_total', { outcome: 'readable' })).toBe(1);
    expect(await value('ingestion_uploads_total', { outcome: 'password-protected' })).toBe(1);
    expect(
      await value('ingestion_extraction_duration_seconds', { mediaType: 'text/plain' }, '_count'),
    ).toBe(2);
  });

  it('every label value is from a fixed set: never an id or an organisation', async () => {
    const id = await f.connect('acme', `tok-${randomUUID()}`);
    await sync()(job('connection.sync', { connectionId: id, trigger: 'scheduled' }));
    for (const m of await registry.getMetricsAsJSON())
      for (const v of m.values as Value[])
        for (const label of Object.values(v.labels)) expect(String(label)).not.toMatch(UUID);
  });
});
