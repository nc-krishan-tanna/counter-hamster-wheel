import { randomUUID } from 'node:crypto';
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
import { createSyncHandler } from '../../src/ingestion/sync-handler.ts';

const doc = (externalId: string, text: string): FetchedDocument => ({
  externalId,
  kind: 'message',
  title: `Generated ${externalId}`,
  url: `https://source.example/${externalId}`,
  author: 'Generated author',
  sourceTimestamp: '2026-12-09T10:00:00.000Z',
  text,
});

/** U12 BR5.7: the worker applies a run's pending push changes before `listChanges`. */
describe('connection.sync with pending push changes', () => {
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
    await f.su(`DELETE FROM push_pending_changes`);
    f.clock.now = new Date();
    token = `tok-${randomUUID()}`;
    connectionId = await f.connect('acme', token);
    testFixture.script(token, {}, [
      { doc: doc('a', 'First generated text.') },
      { doc: doc('b', 'Second generated text.') },
    ]);
    await run();
  });

  const run = () =>
    createSyncHandler({
      api,
      store: f.store,
      keyring: f.keyring,
      connectors: loadRegistry({ testFlag: true }).available,
      installMode: 'hosted',
    })({
      jobId: `connection.sync/${randomUUID()}`,
      organisationId: f.s.acme.organisationId,
      type: 'connection.sync',
      version: 1,
      payload: { connectionId, trigger: 'push' },
      attempts: 1,
      maxAttempts: 3,
      createdAt: new Date(),
      runAfter: new Date(),
    } satisfies Job);
  /** A pending row as the push intake saves it, received `secondsAgo` before the api clock. */
  const pend = (externalId: string, type: 'upsert' | 'delete', secondsAgo = 5) =>
    f.su(
      `INSERT INTO push_pending_changes (organisation_id, connection_id, external_id, change_type, scope_id, received_at)
       VALUES ($1, $2, $3, $4, 'folder-1', $5)
       ON CONFLICT (connection_id, external_id) DO UPDATE SET change_type = EXCLUDED.change_type, received_at = EXCLUDED.received_at`,
      [
        f.s.acme.organisationId,
        connectionId,
        externalId,
        type,
        new Date(f.clock.now.getTime() - secondsAgo * 1000),
      ],
    );
  const status = async () =>
    Object.fromEntries(
      (
        await f.su(`SELECT external_id, status FROM source_documents WHERE connection_id = $1`, [
          connectionId,
        ])
      ).rows.map((r) => [r.external_id, r.status]),
    );
  const pending = async () =>
    (
      await f.su(`SELECT external_id FROM push_pending_changes WHERE connection_id = $1`, [
        connectionId,
      ])
    ).rows.map((r) => r.external_id);
  const cursor = async () => (await f.row('connections', { connection_id: connectionId }))?.cursor;

  it('applies the pending changes as a first page, before listChanges: a delete marks the document deleted, an upsert is fetched and stored', async () => {
    // `c` exists at the source but is not in its change log: only the push can bring it in.
    testFixture.setDocument(token, doc('c', 'Third generated text.'));
    await pend('a', 'delete', 10);
    await pend('c', 'upsert', 5);
    const before = testFixture.calls(token).length;
    await run();
    expect(testFixture.calls(token).slice(before)).toEqual(['fetchDocument:c', 'listChanges:2']);
    expect(await status()).toEqual({ a: 'deleted-at-source', b: 'active', c: 'active' });
    expect(await cursor()).toBe('2');
    expect(await pending()).toEqual([]);
  });

  it('a failed run leaves the rows and the cursor; the next run applies them again', async () => {
    testFixture.setDocument(token, doc('c', 'Third generated text.'));
    await pend('c', 'upsert');
    testFixture.setScript(token, { listError: { code: 'unavailable' } });
    await run();
    expect(await cursor()).toBe('2');
    expect(await pending()).toEqual(['c']);
    testFixture.setScript(token, {});
    await f.su(
      `UPDATE connections SET sync_running_until = NULL, next_check_at = NULL WHERE connection_id = $1`,
      [connectionId],
    );
    await run();
    expect(await pending()).toEqual([]);
    expect((await status()).c).toBe('active');
  });

  it('with no pending rows the run calls listChanges first, as before', async () => {
    const before = testFixture.calls(token).length;
    await run();
    expect(testFixture.calls(token).slice(before)[0]).toBe('listChanges:2');
  });
});
