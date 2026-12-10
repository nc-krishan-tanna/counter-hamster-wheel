import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { testFixture } from '@ce/connectors/test-fixture/index';
import type { Job } from '../../src/jobs/job-queue.ts';
import { SYSTEM_TOKENS, u8Api, type U8Api } from './harness.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const P1 = 'project:g-p-generated000001';
const COUNTS = { conversations: 3, imported: 1, unchanged: 1, skipped: 1, outsideProjects: 1 };

/** U13 BR5.4, BR6.4, NFR10.12: export runs, the worker's export routes and the clean-up. */
describe('export runs and clean-up', () => {
  let f: U8Api;
  let connection: string;
  const org = () => f.s.acme.organisationId;

  beforeAll(async () => {
    f = await u8Api();
  });
  afterAll(() => f.close());
  beforeEach(async () => {
    await f.resetIngestion();
    await f.su(`DELETE FROM export_imports`);
    const store = f.store.forOrganisation(org());
    await store.deleteMany((await store.list()).map((o) => o.key));
    testFixture.setExportImport({
      label: 'Generated export',
      mediaTypes: ['application/zip'],
      maxBytes: 1024 * 1024,
    });
    f.clock.now = new Date();
    connection = await f.connection('acme', {
      account: null,
      health: 'ok',
      scopes: [{ scopeId: P1, kind: 'project', label: 'Project 00000001' }],
    });
  });

  const internal = (method: 'GET' | 'POST', url: string, body?: object) =>
    f.call({
      method,
      url,
      host: 'api',
      token: SYSTEM_TOKENS.worker,
      headers: { 'x-organisation-id': org() },
      ...(body ? { body } : {}),
    });
  /** An import in `status`, holding a stored zip. */
  async function anImport(status: string, o: { by?: string; at?: Date } = {}) {
    const id = randomUUID();
    const key = `${org()}/exports/${id}.zip`;
    await f.store.forOrganisation(org()).put(key, Buffer.from('PK generated'));
    await f.su(
      `INSERT INTO export_imports (id, organisation_id, connection_id, uploaded_by, size_bytes, status, object_key,
                                   projects_chosen, created_at, updated_at)
       VALUES ($1, $2, $3, $4, 12, $5, $6, $7, $8, $8)`,
      [
        id,
        org(),
        connection,
        o.by ?? `p-${id}`,
        status,
        key,
        JSON.stringify([P1]),
        o.at ?? f.clock.now,
      ],
    );
    return { id, key };
  }
  const objects = async () => (await f.store.forOrganisation(org()).list()).map((o) => o.key);
  const row = (id: string) => f.row('export_imports', { id });
  const start = (exportImportId: string) =>
    internal('POST', `/internal/ingestion/connections/${connection}/sync-runs`, {
      trigger: 'export',
      exportImportId,
    });
  const finishBody = (o: Record<string, unknown> = {}) => ({
    documentsSeen: 2,
    documentsFetched: 2,
    documentsChanged: 1,
    documentsSkipped: 1,
    failure: null,
    continue: false,
    exportImport: {
      counts: COUNTS,
      problems: [{ conversationId: 'c-9', title: 'Generated title', reason: 'empty' }],
      moreProblems: 0,
    },
    ...o,
  });

  describe('start, renew, finish', () => {
    it('start with trigger export runs while the breaker is open, and links the run', async () => {
      const { id } = await anImport('importing');
      await f.su(`INSERT INTO connector_kind_breakers (kind_id, open_until) VALUES ($1, $2)`, [
        'test-fixture',
        new Date(f.clock.now.getTime() + HOUR),
      ]);
      const a = await start(id);
      expect(a.json()).toMatchObject({ action: 'run', scopes: [{ scopeId: P1 }] });
      const run = (a.json() as { syncRunId: string }).syncRunId;
      expect(await row(id)).toMatchObject({ sync_run_id: run });
      expect(await f.row('sync_runs', { sync_run_id: run })).toMatchObject({ trigger: 'export' });
    });

    it('start answers busy while another run holds the claim, and skips an import not importing', async () => {
      const { id } = await anImport('importing');
      await f.su(`UPDATE connections SET sync_running_until = $2 WHERE connection_id = $1`, [
        connection,
        new Date(f.clock.now.getTime() + HOUR),
      ]);
      expect((await start(id)).json()).toEqual({ action: 'busy' });
      const choosing = await anImport('choosing');
      expect((await start(choosing.id)).json()).toMatchObject({ action: 'skip' });
      await f.su(`UPDATE connections SET state = 'disabled' WHERE connection_id = $1`, [
        connection,
      ]);
      expect((await start(id)).json()).toEqual({ action: 'skip', reason: 'disabled' });
    });

    it('renew extends the claim to now plus 10 minutes; 409 once the run is finished', async () => {
      const { id } = await anImport('importing');
      const run = ((await start(id)).json() as { syncRunId: string }).syncRunId;
      // Renewed every 2 minutes, the claim is still held 15 minutes later without a commit.
      for (let minute = 2; minute <= 16; minute += 2) {
        f.clock.now = new Date(f.clock.now.getTime() + 2 * 60_000);
        const a = await internal('POST', `/internal/ingestion/sync-runs/${run}/renew`);
        expect(a.statusCode).toBe(200);
      }
      const conn = await f.row('connections', { connection_id: connection });
      expect(conn!.sync_running_until).toEqual(new Date(f.clock.now.getTime() + 10 * 60_000));
      // A claim left to lapse is lost.
      f.clock.now = new Date(f.clock.now.getTime() + 11 * 60_000);
      expect(
        (await internal('POST', `/internal/ingestion/sync-runs/${run}/renew`)).statusCode,
      ).toBe(409);
      await internal('POST', `/internal/ingestion/sync-runs/${run}/finish`, finishBody());
      expect(
        (await internal('POST', `/internal/ingestion/sync-runs/${run}/renew`)).statusCode,
      ).toBe(409);
    });

    it('finish writes counts and problems, moves to done, deletes the zip and leaves health alone', async () => {
      const { id, key } = await anImport('importing');
      const before = await f.row('connections', { connection_id: connection });
      const run = ((await start(id)).json() as { syncRunId: string }).syncRunId;
      const a = await internal('POST', `/internal/ingestion/sync-runs/${run}/finish`, finishBody());
      expect(a.statusCode).toBe(200);
      expect(a.json()).toMatchObject({ exportStatus: 'done' });
      expect(await row(id)).toMatchObject({
        status: 'done',
        counts: COUNTS,
        problems: { items: [{ conversationId: 'c-9', reason: 'empty' }], more: 0 },
        object_key: null,
      });
      expect(await objects()).not.toContain(key);
      const after = await f.row('connections', { connection_id: connection });
      for (const k of ['health', 'last_sync_at', 'last_error', 'failure_kind', 'next_check_at'])
        expect(after![k]).toEqual(before![k]);
      expect(after!.sync_running_until).toBeNull();
    });

    it('a failed finish moves the import to failed with the reason', async () => {
      const { id } = await anImport('importing');
      const run = ((await start(id)).json() as { syncRunId: string }).syncRunId;
      const a = await internal(
        'POST',
        `/internal/ingestion/sync-runs/${run}/finish`,
        finishBody({
          failure: {
            kind: 'passing',
            code: 'export-failed',
            message: 'the import stopped making progress',
          },
        }),
      );
      expect(a.json()).toMatchObject({ exportStatus: 'failed' });
      expect(await row(id)).toMatchObject({
        status: 'failed',
        refused_reason: 'the import stopped making progress',
      });
      const health = await f.row('connections', { connection_id: connection });
      expect(health!.health).toBe('ok');
      expect(await f.su(`SELECT 1 FROM connector_kind_breakers`).then((r) => r.rows)).toEqual([]);
    });
  });

  describe("the worker's export routes", () => {
    it('GET answers what the job needs; skip for a finished import', async () => {
      const { id, key } = await anImport('scanning');
      expect((await internal('GET', `/internal/ingestion/exports/${id}`)).json()).toEqual({
        action: 'run',
        status: 'scanning',
        connectionId: connection,
        kindId: 'test-fixture',
        objectKey: key,
        sizeBytes: 12,
        projectsChosen: [P1],
      });
      await f.su(`UPDATE export_imports SET status = 'done' WHERE id = $1`, [id]);
      expect((await internal('GET', `/internal/ingestion/exports/${id}`)).json()).toMatchObject({
        action: 'skip',
      });
      expect(
        (await internal('GET', `/internal/ingestion/exports/${randomUUID()}`)).statusCode,
      ).toBe(404);
    });

    it('scan-result moves to choosing with the projects, or to refused deleting the zip', async () => {
      const a = await anImport('scanning');
      const projects = [{ scopeId: P1, label: 'Project 00000001', conversations: 2 }];
      expect(
        (
          await internal('POST', `/internal/ingestion/exports/${a.id}/scan-result`, {
            outcome: 'choosing',
            projects,
          })
        ).json(),
      ).toEqual({ moved: true });
      expect(await row(a.id)).toMatchObject({ status: 'choosing', projects_found: projects });
      const b = await anImport('scanning');
      await internal('POST', `/internal/ingestion/exports/${b.id}/scan-result`, {
        outcome: 'refused',
        reason: 'not a zip',
      });
      expect(await row(b.id)).toMatchObject({
        status: 'refused',
        refused_reason: 'not a zip',
        object_key: null,
      });
      expect(await objects()).toEqual([a.key]);
      expect(
        (
          await internal('POST', `/internal/ingestion/exports/${b.id}/scan-result`, {
            outcome: 'choosing',
            projects,
          })
        ).json(),
      ).toEqual({ moved: false });
    });

    it('fail moves an open import to failed with the reason and deletes the zip', async () => {
      const { id } = await anImport('importing');
      const a = await internal('POST', `/internal/ingestion/exports/${id}/fail`, {
        reason: 'the export needs more memory than an import may use',
      });
      expect(a.json()).toEqual({ moved: true });
      expect(await row(id)).toMatchObject({ status: 'failed', object_key: null });
      expect(await objects()).toEqual([]);
    });
  });

  describe('source.orphan-cleanup (BR5.4)', () => {
    const cleanUp = () =>
      f.ingestion.contentJobs['source.orphan-cleanup']({
        jobId: randomUUID(),
        organisationId: org(),
        type: 'source.orphan-cleanup',
        version: 1,
        payload: {},
        attempts: 1,
        maxAttempts: 3,
        createdAt: new Date(),
        runAfter: new Date(),
      } as Job);

    it('deletes export objects with no open import and keeps those of open imports', async () => {
      const open = await anImport('choosing');
      const orphan = `${org()}/exports/${randomUUID()}.zip`;
      await f.store.forOrganisation(org()).put(orphan, Buffer.from('PK orphan'));
      f.clock.now = new Date(f.clock.now.getTime() + 2 * DAY);
      await cleanUp();
      expect(await objects()).toEqual([open.key]);
    });

    it('fails stale scanning and importing rows, and choosing rows untouched for 7 days', async () => {
      const now = f.clock.now;
      const scan = await anImport('scanning', { at: new Date(now.getTime() - 3 * HOUR) });
      const run = await anImport('importing', { at: new Date(now.getTime() - 3 * HOUR) });
      const chose = await anImport('choosing', { at: new Date(now.getTime() - 8 * DAY) });
      const fresh = await anImport('choosing', { at: new Date(now.getTime() - DAY) });
      await cleanUp();
      expect(await row(scan.id)).toMatchObject({
        status: 'failed',
        refused_reason: 'the import was interrupted',
      });
      expect(await row(run.id)).toMatchObject({ status: 'failed', object_key: null });
      expect(await row(chose.id)).toMatchObject({
        status: 'failed',
        refused_reason: 'no projects were chosen within 7 days',
      });
      expect(await row(fresh.id)).toMatchObject({ status: 'choosing' });
      expect(await objects()).toEqual([fresh.key]);
    });

    it('deletes the zip of a finished row still holding one', async () => {
      const done = await anImport('done');
      await cleanUp();
      expect(await row(done.id)).toMatchObject({ object_key: null });
      expect(await objects()).toEqual([]);
    });
  });
});
