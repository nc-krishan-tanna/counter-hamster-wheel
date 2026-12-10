import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { testFixture } from '@ce/connectors/test-fixture/index';
import type { Job } from '../../src/jobs/job-queue.ts';
import { DeferError } from '../../src/jobs/runner.ts';
import {
  chat,
  exportZip,
  type ExportConversation,
} from '../../../connectors/test/chatgpt/export-fixtures.ts';
import { bytesOf } from '../../../connectors/test/chatgpt/zip-writer.ts';
import { createIngestionApiClient } from '../../../worker/src/ingestion/api-client.ts';
import { createExportHandler } from '../../../worker/src/ingestion/export-handler.ts';
import { multipart, SYSTEM_TOKENS, u8Api, type U8Api } from './harness.ts';

const P1 = 'g-p-generated000001';
const P2 = 'g-p-generated000002';
const DAY1 = Date.UTC(2026, 10, 30, 10) / 1000;
const DAY2 = Date.UTC(2026, 11, 1, 10) / 1000;

/**
 * U13 W4, W5 (BR3.3, BR5.3, BR5.6, BR6.4): one synthetic export through upload, scan, choose,
 * import and done, with the real api, database, store and the worker's export handler (its
 * thread a real `Worker`).
 */
describe('export flow', () => {
  let f: U8Api;
  let contributor: { id: string; cookie: string };
  let connection: string;
  let handle: ReturnType<typeof createExportHandler>;

  beforeAll(async () => {
    f = await u8Api();
    contributor = await f.personCookie('acme', 'Contributor');
    handle = createExportHandler({
      api: createIngestionApiClient({
        apiUrl: f.apiUrl,
        systemToken: SYSTEM_TOKENS.worker,
        host: 'api',
      }),
      store: f.store,
      testConnector: true,
      log: () => {},
    });
  });
  afterAll(() => f.close());
  beforeEach(async () => {
    await f.resetIngestion();
    await f.su(`DELETE FROM export_imports`);
    testFixture.setExportImport({
      label: 'Generated export',
      mediaTypes: ['application/zip'],
      maxBytes: 1024 * 1024,
    });
    connection = await f.connection('acme', { account: null, scopes: [] });
  });

  const job = (type: 'export.scan' | 'export.import', exportImportId: string): Job => ({
    jobId: `${type}/${randomUUID()}`,
    organisationId: f.s.acme.organisationId,
    type,
    version: 1,
    payload: { exportImportId },
    attempts: 1,
    maxAttempts: 1,
    createdAt: new Date(),
    runAfter: new Date(),
  });
  const row = (id: string) => f.row('export_imports', { id });
  const docs = async () =>
    (
      await f.su(
        `SELECT external_id, scope_id, status, current_version FROM source_documents
          WHERE connection_id = $1 ORDER BY external_id`,
        [connection],
      )
    ).rows;

  /** Upload, scan, choose P1, import; answers the import's id. */
  async function importOnce(conversations: ExportConversation[], choose = [`project:${P1}`]) {
    const body = multipart('export.zip', bytesOf(exportZip(conversations)));
    const up = await f.call({
      method: 'POST',
      url: `/v1/connections/${connection}/exports`,
      cookie: contributor.cookie,
      payload: body.payload,
      headers: { 'content-type': body.contentType, 'idempotency-key': randomUUID() },
    });
    expect(up.statusCode).toBe(202);
    const id = (up.json() as { exportImportId: string }).exportImportId;
    await handle(job('export.scan', id));
    expect(await row(id)).toMatchObject({ status: 'choosing' });
    const chosen = await f.call({
      method: 'PUT',
      url: `/v1/exports/${id}/projects`,
      cookie: contributor.cookie,
      body: { scopeIds: choose },
    });
    expect(chosen.statusCode).toBe(200);
    return id;
  }

  const first = () => [
    chat('c-1', P1, { at: DAY1 }),
    chat('c-2', P1, { at: DAY2 }),
    chat('c-3', P2),
    chat('c-4', null),
  ];

  it('stores the chosen project days with their scope, publishes content.changed, then done', async () => {
    const id = await importOnce(first());
    const before = await f.row('connections', { connection_id: connection });
    await handle(job('export.import', id));
    const done = await row(id);
    expect(done).toMatchObject({
      status: 'done',
      object_key: null,
      counts: { conversations: 4, imported: 2, unchanged: 0, skipped: 0, outsideProjects: 2 },
    });
    expect(await docs()).toEqual([
      {
        external_id: 'conv:c-1:2026-11-30',
        scope_id: `project:${P1}`,
        status: 'active',
        current_version: 1,
      },
      {
        external_id: 'conv:c-2:2026-12-01',
        scope_id: `project:${P1}`,
        status: 'active',
        current_version: 1,
      },
    ]);
    expect(await f.jobs('content.changed')).toHaveLength(2);
    const objects = await f.store.forOrganisation(f.s.acme.organisationId).list();
    expect(objects.some((o) => o.key.includes('/exports/'))).toBe(false);
    const conn = await f.row('connections', { connection_id: connection });
    // BR6.4: the run shares the claim (released) but never the connection's health.
    expect(conn).toMatchObject({
      health: before!.health,
      last_sync_at: before!.last_sync_at,
      sync_running_until: null,
    });
  });

  it('the same export again is all unchanged; a newer one adds a version and keeps the rest', async () => {
    await handle(job('export.import', await importOnce(first())));
    const again = await importOnce(first());
    await handle(job('export.import', again));
    expect(await row(again)).toMatchObject({
      status: 'done',
      counts: { imported: 0, unchanged: 2 },
    });
    expect(await f.jobs('content.changed')).toHaveLength(2);

    // c-1 edited on its day; c-2 missing from the newer export.
    const newer = await importOnce([chat('c-1', P1, { at: DAY1, text: 'Generated edit' })]);
    await handle(job('export.import', newer));
    expect(await row(newer)).toMatchObject({ status: 'done', counts: { imported: 1 } });
    expect(await docs()).toEqual([
      expect.objectContaining({ external_id: 'conv:c-1:2026-11-30', current_version: 2 }),
      expect.objectContaining({
        external_id: 'conv:c-2:2026-12-01',
        status: 'active',
        current_version: 1,
      }),
    ]);
  });

  it('an import while a sync holds the claim is deferred, then completes', async () => {
    const id = await importOnce(first());
    await f.su(`UPDATE connections SET sync_running_until = $2 WHERE connection_id = $1`, [
      connection,
      new Date(f.clock.now.getTime() + 5 * 60_000),
    ]);
    await expect(handle(job('export.import', id))).rejects.toBeInstanceOf(DeferError);
    expect(await row(id)).toMatchObject({ status: 'importing' });
    await f.su(`UPDATE connections SET sync_running_until = NULL WHERE connection_id = $1`, [
      connection,
    ]);
    await handle(job('export.import', id));
    expect(await row(id)).toMatchObject({ status: 'done' });
  });
});
