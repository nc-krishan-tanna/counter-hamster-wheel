import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Job } from '@ce/api/jobs/job-queue';
import { DeferError } from '@ce/api/jobs/runner';
import { objectKeys } from '@ce/api/ingestion/object-store';
import { loadRegistry } from '@ce/connectors/registry';
import { testFixture, TEST_FIXTURE_KIND } from '@ce/connectors/test-fixture/index';
import type { Connector, FetchedDocument } from '@ce/connectors/contract';
import { u8Api, SYSTEM_TOKENS, type U8Api } from '../../../api/test/ingestion/harness.ts';
import {
  createIngestionApiClient,
  type IngestionApiClient,
} from '../../src/ingestion/api-client.ts';
import { createSyncHandler, type SyncHandlerDeps } from '../../src/ingestion/sync-handler.ts';

const doc = (
  externalId: string,
  text: string,
  over: Partial<FetchedDocument> = {},
): FetchedDocument => ({
  externalId,
  kind: 'document',
  title: `Generated ${externalId}`,
  url: `https://source.example/${externalId}`,
  author: 'Generated author',
  sourceTimestamp: '2026-11-30T10:00:00.000Z',
  text,
  ...over,
});

/** W4 (BR2.4, BR3.4 to BR3.9, BR4.1, BR6.1, AC1.8.1): one connection's sync, worker with api. */
describe('connection.sync', () => {
  let f: U8Api;
  let api: IngestionApiClient;
  let token: string;
  let connectionId: string;

  beforeAll(async () => {
    f = await u8Api();
    api = createIngestionApiClient({
      apiUrl: f.apiUrl,
      systemToken: SYSTEM_TOKENS.worker,
      host: 'api',
    });
  });
  afterAll(() => f.close());
  beforeEach(async () => {
    await f.resetIngestion();
    await f.setPolicy('acme', 'keep-raw-admin-only');
    token = `tok-${randomUUID()}`;
    connectionId = await f.connect('acme', token);
  });

  const handler = (over: Partial<SyncHandlerDeps> = {}) =>
    createSyncHandler({
      api,
      store: f.store,
      keyring: f.keyring,
      connectors: loadRegistry({ testFlag: true }).available,
      installMode: 'hosted',
      ...over,
    });
  const job = (
    over: { connectionId?: string; trigger?: string; org?: 'acme' | 'globex' } = {},
  ): Job => ({
    jobId: `connection.sync/${randomUUID()}`,
    organisationId: f.s[over.org ?? 'acme'].organisationId,
    type: 'connection.sync',
    version: 1,
    payload: {
      connectionId: over.connectionId ?? connectionId,
      trigger: over.trigger ?? 'scheduled',
    },
    attempts: 1,
    maxAttempts: 3,
    createdAt: new Date(),
    runAfter: new Date(),
  });
  const run = (over: Parameters<typeof job>[0] = {}, deps: Partial<SyncHandlerDeps> = {}) =>
    handler(deps)(job(over));
  const docs = async (id = connectionId) =>
    (
      await f.su(
        `SELECT source_document_id, external_id, status, current_version, current_content_hash, title
           FROM source_documents WHERE connection_id = $1 ORDER BY external_id`,
        [id],
      )
    ).rows;
  const versions = async (id = connectionId) =>
    (
      await f.su(
        `SELECT v.* FROM source_document_versions v JOIN source_documents d USING (source_document_id)
          WHERE d.connection_id = $1 ORDER BY d.external_id, v.version_number`,
        [id],
      )
    ).rows;
  const lastRun = async (id = connectionId) =>
    (
      await f.su(
        `SELECT * FROM sync_runs WHERE connection_id = $1 ORDER BY started_at DESC LIMIT 1`,
        [id],
      )
    ).rows[0];
  const connection = (id = connectionId) => f.row('connections', { connection_id: id });
  /** The last path part of every object stored for one document (`text`, `raw`). */
  const objectsOf = async (sourceDocumentId: string) =>
    (
      await f.store
        .forOrganisation(f.s.acme.organisationId)
        .list(`${f.s.acme.organisationId}/docs/${sourceDocumentId}/`)
    )
      .map((o) => o.key.split('/').at(-1))
      .sort();

  describe('basics', () => {
    beforeEach(() =>
      testFixture.script(token, {}, [
        { doc: doc('a', 'First generated text.') },
        { doc: doc('b', 'Second generated text.') },
      ]),
    );

    // U9 (PD1): a first sync's versions are backfill, queued on content.backfill with the trigger.
    it('a first sync stores every document in scope, writes text objects, and queues one content.backfill each', async () => {
      await run({ trigger: 'first-run' });
      const stored = await docs();
      expect(stored.map((d) => [d.external_id, d.status, d.current_version])).toEqual([
        ['a', 'active', 1],
        ['b', 'active', 1],
      ]);
      const v = await versions();
      const text = await f.store
        .forOrganisation(f.s.acme.organisationId)
        .get(v[0]!.text_ref as string);
      expect(text.toString('utf8')).toBe('First generated text.');
      expect(await f.jobs('content.changed')).toHaveLength(0);
      const jobs = await f.jobs('content.backfill');
      expect(jobs).toHaveLength(2);
      expect(jobs.map((j) => j.key).sort()).toEqual(
        stored.map((d) => `${d.source_document_id}:${d.current_content_hash}`).sort(),
      );
      expect(jobs[0]!.payload).toEqual({
        sourceDocumentId: expect.any(String),
        connectionId,
        contentHash: expect.any(String),
        changedAt: '2026-11-30T10:00:00.000Z',
        trigger: 'first-run',
      });
      expect(await lastRun()).toMatchObject({
        outcome: 'ok',
        documents_seen: 2,
        documents_changed: 2,
      });
      expect(await connection()).toMatchObject({
        health: 'ok',
        cursor: '2',
        sync_running_until: null,
      });
    });

    it('a second sync with no change writes nothing and queues nothing', async () => {
      await run();
      await f.su(`UPDATE connections SET cursor = NULL WHERE connection_id = $1`, [connectionId]);
      await run();
      expect(await versions()).toHaveLength(2);
      expect(await f.jobs('content.changed')).toHaveLength(2);
    });

    it('an edited document gets version 2 and one job; a title-only change updates metadata and queues nothing', async () => {
      await run();
      testFixture.put(token, doc('a', 'First generated text, edited.'));
      await run();
      expect((await docs()).find((d) => d.external_id === 'a')?.current_version).toBe(2);
      expect(await f.jobs('content.changed')).toHaveLength(3);
      testFixture.put(token, doc('b', 'Second generated text.', { title: 'Renamed generated b' }));
      await run();
      expect((await docs()).find((d) => d.external_id === 'b')).toMatchObject({
        title: 'Renamed generated b',
        current_version: 1,
      });
      expect(await f.jobs('content.changed')).toHaveLength(3);
    });
  });

  describe('scope', () => {
    it('ignores a document outside the chosen scopes', async () => {
      testFixture.script(token, {}, [
        { doc: doc('in', 'Inside text.'), scopeId: 'folder-1' },
        { doc: doc('out', 'Outside text.'), scopeId: 'folder-9' },
      ]);
      await run();
      expect((await docs()).map((d) => d.external_id)).toEqual(['in']);
    });

    it('with no scopes chosen stores nothing and succeeds, without calling the connector', async () => {
      const none = await f.connect('acme', token, { scopes: [] });
      testFixture.script(token, {}, [{ doc: doc('a', 'Some text.') }]);
      await run({ connectionId: none });
      expect(await docs(none)).toEqual([]);
      expect(await lastRun(none)).toMatchObject({ outcome: 'ok' });
      expect(testFixture.calls(token)).toEqual([]);
    });

    it('a deletion marks the document deleted-at-source and keeps its versions; reappearing makes it active again', async () => {
      testFixture.script(token, {}, [{ doc: doc('a', 'Kept text.') }]);
      await run();
      testFixture.remove(token, 'a');
      await run();
      expect((await docs())[0]).toMatchObject({ status: 'deleted-at-source', current_version: 1 });
      expect(await versions()).toHaveLength(1);
      testFixture.put(token, doc('a', 'Kept text.'));
      await run();
      expect((await docs())[0]).toMatchObject({ status: 'active', current_version: 1 });
      expect(await f.jobs('content.changed')).toHaveLength(1);
    });
  });

  describe('bad documents', () => {
    it('skips and counts a contract-breaking, an empty and an over-25 MB document; the rest are stored (partial)', async () => {
      testFixture.script(token, {}, [
        { doc: doc('good', 'Good text.') },
        {
          externalId: 'broken',
          doc: { invalid: { externalId: 'broken', kind: 'email', text: 1 } },
        },
        { doc: doc('empty', '  \n\n ') },
        { doc: doc('huge', 'Big.', { raw: new Uint8Array(25 * 1024 * 1024 + 1) }) },
        { externalId: 'failing', doc: { error: 'unavailable' } },
      ]);
      await run();
      expect((await docs()).map((d) => d.external_id)).toEqual(['good']);
      expect(await lastRun()).toMatchObject({
        outcome: 'partial',
        documents_seen: 5,
        documents_changed: 1,
        documents_skipped: 4,
      });
      expect((await connection())?.health).toBe('ok');
    });
  });

  describe('sensitive-content policy', () => {
    it('under discard-raw-keep-excerpt writes no raw object and sets the text expiry', async () => {
      await f.setPolicy('acme', 'discard-raw-keep-excerpt');
      testFixture.script(token, {}, [
        {
          doc: doc('a', 'Text with raw.', {
            raw: new Uint8Array([1, 2, 3]),
            mediaType: 'application/pdf',
          }),
        },
      ]);
      await run();
      const [v] = await versions();
      expect(v).toMatchObject({ raw_content_ref: null, text_expires_at: expect.any(Date) });
      const expiry = (v!.text_expires_at as Date).getTime() - (v!.stored_at as Date).getTime();
      expect(Math.round(expiry / 86_400_000)).toBe(7);
      expect(await objectsOf(v!.source_document_id as string)).toEqual(['text']);
    });

    it('under keep stores the raw bytes', async () => {
      testFixture.script(token, {}, [{ doc: doc('a', 'Text.', { raw: new Uint8Array([9, 9]) }) }]);
      await run();
      const [v] = await versions();
      expect(v!.raw_content_ref).toMatch(/\/raw$/);
      const raw = await f.store
        .forOrganisation(f.s.acme.organisationId)
        .get(v!.raw_content_ref as string);
      expect([...raw]).toEqual([9, 9]);
    });

    it('a policy switched to discard between check and commit drops the raw object', async () => {
      testFixture.script(token, {}, [{ doc: doc('a', 'Text.', { raw: new Uint8Array([7]) }) }]);
      const switching: IngestionApiClient = {
        ...api,
        async pageCheck(...args) {
          const answer = await api.pageCheck(...args);
          await f.setPolicy('acme', 'discard-raw-keep-excerpt');
          return answer;
        },
      };
      await run({}, { api: switching });
      const [v] = await versions();
      expect(v).toMatchObject({ raw_content_ref: null, text_expires_at: expect.any(Date) });
      expect(await objectsOf(v!.source_document_id as string)).toEqual(['text']);
    });
  });

  describe('run bounds', () => {
    it('stops at the document limit, saves the cursor and queues a continuation that finishes the listing with nothing stored twice', async () => {
      testFixture.script(
        token,
        {},
        Array.from({ length: 5 }, (_, i) => ({ doc: doc(`d${i}`, `Generated text ${i}.`) })),
      );
      const limits = { pageSize: 2, maxDocuments: 3, maxRunMs: 60_000 };
      await run({}, { limits });
      expect(await docs()).toHaveLength(4);
      expect(await lastRun()).toMatchObject({ outcome: 'partial' });
      expect((await connection())?.cursor).toBe('4');
      const queued = await f.jobs('connection.sync');
      expect(queued.map((j) => j.payload.trigger)).toEqual(['continuation']);
      await run({ trigger: 'continuation' }, { limits });
      expect(await docs()).toHaveLength(5);
      expect(await versions()).toHaveLength(5);
      expect(await f.jobs('content.changed')).toHaveLength(5);
      expect(await lastRun()).toMatchObject({ outcome: 'ok', trigger: 'continuation' });
    });

    it('a worker killed between object writes and commit leaves only orphans, and the rerun stores each document once', async () => {
      testFixture.script(token, {}, [{ doc: doc('a', 'Orphaned first time.') }]);
      const dying: IngestionApiClient = {
        ...api,
        async pageCommit() {
          throw Object.assign(new Error('killed'), { code: 'killed' });
        },
      };
      await run({}, { api: dying });
      expect(await versions()).toEqual([]);
      const objects = await f.store.forOrganisation(f.s.acme.organisationId).list();
      expect(objects.length).toBeGreaterThan(0);
      // The killed worker never finished: its claim runs out after 10 minutes. Expire it by the
      // service's own (frozen) clock, not the database's, or a slow run sees it still held.
      await f.su(`UPDATE connections SET sync_running_until = $2 WHERE connection_id = $1`, [
        connectionId,
        new Date(f.clock.now.getTime() - 1000),
      ]);
      await run();
      expect(await versions()).toHaveLength(1);
      expect(await f.jobs('content.changed')).toHaveLength(1);
    });
  });

  describe('credentials', () => {
    it('opens the sealed credentials with the connection binding; a value copied from another connection fails to open', async () => {
      testFixture.script(token, {}, [{ doc: doc('a', 'Text.') }]);
      const other = await f.connect('acme', `other-${randomUUID()}`);
      await f.su(
        `UPDATE connections SET sealed_credentials = (SELECT sealed_credentials FROM connections WHERE connection_id = $1) WHERE connection_id = $2`,
        [connectionId, other],
      );
      await run({ connectionId: other });
      expect(await lastRun(other)).toMatchObject({
        outcome: 'failed',
        error_code: 'credentials-unreadable',
      });
      expect(await connection(other)).toMatchObject({ health: 'failed', failure_kind: 'access' });
      expect(testFixture.calls(token)).toEqual([]);
      await run();
      expect(await docs()).toHaveLength(1);
    });
  });

  describe('skipping', () => {
    it('answers skip, and the job completes, for a suspended organisation, a disabled or removed connection, a built-in kind and an open breaker', async () => {
      const cases: [string, () => Promise<unknown>, () => Promise<unknown>][] = [
        [
          'suspended',
          () =>
            f.su(`UPDATE organisations SET status = 'suspended' WHERE organisation_id = $1`, [
              f.s.acme.organisationId,
            ]),
          () =>
            f.su(`UPDATE organisations SET status = 'active' WHERE organisation_id = $1`, [
              f.s.acme.organisationId,
            ]),
        ],
        [
          'disabled',
          () =>
            f.su(`UPDATE connections SET state = 'disabled' WHERE connection_id = $1`, [
              connectionId,
            ]),
          () =>
            f.su(`UPDATE connections SET state = 'active' WHERE connection_id = $1`, [
              connectionId,
            ]),
        ],
        [
          'removed',
          () =>
            f.su(`UPDATE connections SET state = 'removed' WHERE connection_id = $1`, [
              connectionId,
            ]),
          () =>
            f.su(`UPDATE connections SET state = 'active' WHERE connection_id = $1`, [
              connectionId,
            ]),
        ],
        [
          'breaker',
          () =>
            f.su(
              `INSERT INTO connector_kind_breakers (kind_id, open_until) VALUES ($1, now() + interval '5 minutes')`,
              [TEST_FIXTURE_KIND],
            ),
          () => f.su(`DELETE FROM connector_kind_breakers`),
        ],
      ];
      for (const [, arrange, undo] of cases) {
        await arrange();
        await expect(run()).resolves.toBeUndefined();
        await undo();
      }
      const upload = await f.uploadConnection('acme');
      await expect(run({ connectionId: upload })).resolves.toBeUndefined();
      expect(await f.su(`SELECT 1 FROM sync_runs`).then((r) => r.rows)).toEqual([]);
      expect(testFixture.calls(token)).toEqual([]);
    });

    it('Sync now runs while the breaker is open', async () => {
      testFixture.script(token, {}, [{ doc: doc('a', 'Text.') }]);
      await f.su(
        `INSERT INTO connector_kind_breakers (kind_id, open_until) VALUES ($1, now() + interval '5 minutes')`,
        [TEST_FIXTURE_KIND],
      );
      await run({ trigger: 'sync-now' });
      expect(await docs()).toHaveLength(1);
    });
  });

  describe('overlap', () => {
    it('a second job while a run is active gets busy and is deferred 30 seconds, then runs', async () => {
      testFixture.script(token, {}, [{ doc: doc('a', 'Text.') }]);
      await f.su(
        `UPDATE connections SET sync_running_until = now() + interval '5 minutes' WHERE connection_id = $1`,
        [connectionId],
      );
      const before = Date.now();
      const deferred = await run().catch((e: unknown) => e);
      expect(deferred).toBeInstanceOf(DeferError);
      const until = (deferred as DeferError).until.getTime();
      expect(until - before).toBeGreaterThanOrEqual(29_000);
      expect(until - before).toBeLessThanOrEqual(31_000);
      await f.su(`UPDATE connections SET sync_running_until = NULL WHERE connection_id = $1`, [
        connectionId,
      ]);
      await run();
      expect(await docs()).toHaveLength(1);
    });

    it('a push during a run produces exactly one follow-up run', async () => {
      testFixture.script(token, {}, [{ doc: doc('a', 'Text.') }]);
      const fixture = loadRegistry({ testFlag: true }).available.find(
        (x) => x.manifest.kindId === 'test-fixture',
      );
      const pushing: Connector = {
        ...fixture!,
        async listChanges(input, ctx) {
          await f.ingestion.requestSync(f.s.acme.organisationId, connectionId, 'push');
          await f.ingestion.requestSync(f.s.acme.organisationId, connectionId, 'push');
          return fixture!.listChanges(input, ctx);
        },
      };
      await run({}, { connectors: [pushing] });
      const queued = await f.jobs('connection.sync');
      expect(queued.map((j) => j.payload)).toEqual([{ connectionId, trigger: 'push' }]);
    });
  });

  describe('failure', () => {
    it('a hanging connector is cut off at its timeout and recorded as timeout; the job completes', async () => {
      testFixture.script(token, { hangList: 'ignore-signal' }, [{ doc: doc('a', 'Text.') }]);
      const started = Date.now();
      await expect(run({}, { timeouts: { listChanges: 200 } })).resolves.toBeUndefined();
      expect(Date.now() - started).toBeLessThan(10_000);
      expect(await lastRun()).toMatchObject({ outcome: 'failed', error_code: 'timeout' });
      expect(await connection()).toMatchObject({ health: 'retrying', failure_kind: 'passing' });
    });

    it('an expired token fails the connection at once (access), and the job still completes', async () => {
      const expired = await f.connect('acme', `expired-${randomUUID()}`);
      await expect(run({ connectionId: expired })).resolves.toBeUndefined();
      expect(await connection(expired)).toMatchObject({
        health: 'failed',
        failure_kind: 'access',
        last_error_code: 'auth-expired',
      });
    });

    it('an object store that cannot be reached fails the sync as storage-unavailable', async () => {
      testFixture.script(token, {}, [{ doc: doc('a', 'Text.') }]);
      const { createObjectStore } = await import('@ce/api/ingestion/object-store');
      const down = createObjectStore({
        endpoint: 'http://127.0.0.1:9',
        publicUrl: 'http://127.0.0.1:9',
        region: 'garage',
        bucket: 'context-engine',
        accessKeyId: 'x',
        secretAccessKey: 'x',
      });
      await run({}, { store: down });
      expect(await lastRun()).toMatchObject({
        outcome: 'failed',
        error_code: 'storage-unavailable',
      });
      expect((await connection())?.health).toBe('retrying');
      expect(objectKeys.text('o', 'd', 1)).toBe('o/docs/d/1/text');
    });
  });
});
