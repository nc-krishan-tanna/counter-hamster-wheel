import { randomUUID } from 'node:crypto';
import { chmodSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Registry } from 'prom-client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Job } from '@ce/api/jobs/job-queue';
import { loadRegistry } from '@ce/connectors/registry';
import { testFixture } from '@ce/connectors/test-fixture/index';
import type { FetchedDocument } from '@ce/connectors/contract';
import { u8Api, SYSTEM_TOKENS, type U8Api } from '../../../api/test/ingestion/harness.ts';
import {
  createIngestionApiClient,
  type IngestionApiClient,
} from '../../src/ingestion/api-client.ts';
import { createSyncHandler, type SyncHandlerDeps } from '../../src/ingestion/sync-handler.ts';
import { createWorkerIngestionMetrics } from '../../src/metrics.ts';

const PDF = 'application/pdf';

/**
 * The `ce-extract` stand-in (as in upload-process.u8): `UNREADABLE:<reason>` is unreadable,
 * `EMPTY` gives no text, anything else answers itself.
 */
const STUB = `
const fs = require('node:fs');
const [input, output] = process.argv.slice(2);
const s = fs.readFileSync(input).toString('utf8');
let answer;
if (s.startsWith('UNREADABLE:')) answer = { ok: false, reason: s.slice(11).trim() };
else if (s.startsWith('EMPTY')) answer = { ok: true, text: '   ' };
else answer = { ok: true, text: 'Extracted: ' + s };
fs.writeFileSync(output, JSON.stringify(answer) + '\\n', { flag: 'wx' });
`;

const rawDoc = (externalId: string, content: string): FetchedDocument =>
  ({
    externalId,
    kind: 'document',
    title: `Generated ${externalId}`,
    sourceTimestamp: '2026-12-08T10:00:00.000Z',
    raw: new TextEncoder().encode(content),
    mediaType: PDF,
  }) as FetchedDocument;

/** U11 BR4.1, NFR6.8: the sync handler extracts raw-only documents with ce-extract. */
describe('connection.sync with raw-only documents', () => {
  let f: U8Api;
  let api: IngestionApiClient;
  let token: string;
  let connectionId: string;
  let stubDir: string;
  let stub: string;
  let scratchRoot: string;

  beforeAll(async () => {
    f = await u8Api();
    api = createIngestionApiClient({
      apiUrl: f.apiUrl,
      systemToken: SYSTEM_TOKENS.worker,
      host: 'api',
    });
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
    token = `tok-${randomUUID()}`;
    connectionId = await f.connect('acme', token);
    scratchRoot = mkdtempSync(join(tmpdir(), 'ce-scratch-'));
  });

  const run = (over: Partial<SyncHandlerDeps> = {}) =>
    createSyncHandler({
      api,
      store: f.store,
      keyring: f.keyring,
      connectors: loadRegistry({ testFlag: true }).available,
      installMode: 'hosted',
      extract: { binary: stub, scratchRoot },
      ...over,
    })({
      jobId: `connection.sync/${randomUUID()}`,
      organisationId: f.s.acme.organisationId,
      type: 'connection.sync',
      version: 1,
      payload: { connectionId, trigger: 'scheduled' },
      attempts: 1,
      maxAttempts: 3,
      createdAt: new Date(),
      runAfter: new Date(),
    } satisfies Job);
  const lastRun = async () =>
    (
      await f.su(
        `SELECT * FROM sync_runs WHERE connection_id = $1 ORDER BY started_at DESC LIMIT 1`,
        [connectionId],
      )
    ).rows[0];
  const versionOf = async (externalId: string) =>
    (
      await f.su(
        `SELECT v.* FROM source_document_versions v JOIN source_documents d USING (source_document_id)
          WHERE d.connection_id = $1 AND d.external_id = $2`,
        [connectionId, externalId],
      )
    ).rows[0];
  const text = async (externalId: string) => {
    const v = await versionOf(externalId);
    const bytes = await f.store.forOrganisation(f.s.acme.organisationId).get(v!.text_ref as string);
    return Buffer.from(bytes).toString('utf8');
  };

  it('extracts raw-only bytes and stores the text as any other document, keeping the raw bytes', async () => {
    testFixture.script(token, {}, [{ doc: rawDoc('a', 'generated pdf words') }]);
    await run();
    expect(await text('a')).toBe('Extracted: generated pdf words');
    expect((await versionOf('a'))!.raw_content_ref).toMatch(/\/raw$/);
    expect(readdirSync(scratchRoot)).toEqual([]);
  });

  it('empty extracted text is skipped as empty; an extractor failure as unreadable', async () => {
    testFixture.script(token, {}, [
      { doc: rawDoc('e', 'EMPTY') },
      { doc: rawDoc('u', 'UNREADABLE:damaged') },
    ]);
    const registry = new Registry();
    await run({ metrics: createWorkerIngestionMetrics(registry) });
    expect(await lastRun()).toMatchObject({ documents_skipped: 2, documents_changed: 0 });
    const skipped = (await registry.getSingleMetric('ingestion_documents_skipped_total')?.get())
      ?.values;
    expect(Object.fromEntries((skipped ?? []).map((v) => [v.labels.code, v.value]))).toEqual({
      empty: 1,
      unreadable: 1,
    });
  });

  it('with the keep-raw policy off, no raw object is stored', async () => {
    await f.setPolicy('acme', 'discard-raw-keep-excerpt');
    testFixture.script(token, {}, [{ doc: rawDoc('a', 'words') }]);
    await run();
    expect(await versionOf('a')).toMatchObject({ raw_content_ref: null });
    expect(await text('a')).toBe('Extracted: words');
  });
});
