import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { testFixture } from '@ce/connectors/test-fixture/index';
import { startIngestionScheduler } from '../../src/ingestion/index.ts';
import { u8Api, type U8Api } from './harness.ts';

/** U13 BR6.2, BR6.5, NFR14.7: export-only connections have no account and are never scheduled. */
describe('export-only connections', () => {
  let f: U8Api;
  let acmeAdmin: string;
  let globexAdmin: string;

  beforeAll(async () => {
    f = await u8Api();
    acmeAdmin = await f.ownerCookie('acme');
    globexAdmin = await f.ownerCookie('globex');
  });
  afterAll(() => f.close());
  beforeEach(async () => {
    await f.resetIngestion();
    testFixture.setExportImport({
      label: 'Generated export',
      mediaTypes: ['application/zip'],
      maxBytes: 1024 * 1024,
    });
  });

  const create = (cookie: string, token: string) =>
    f.call({
      method: 'POST',
      url: '/v1/connections',
      cookie,
      org: cookie === globexAdmin ? 'globex' : 'acme',
      body: {
        kindId: 'test-fixture',
        displayName: 'Generated export-only',
        credentials: { token },
      },
    });

  it('a null account skips the one-account check: two organisations each have one', async () => {
    testFixture.script('export-only-a', { externalAccountId: null });
    testFixture.script('export-only-b', { externalAccountId: null });
    const a = await create(acmeAdmin, 'export-only-a');
    const b = await create(globexAdmin, 'export-only-b');
    const again = await create(acmeAdmin, 'export-only-a');
    expect([a.statusCode, b.statusCode, again.statusCode]).toEqual([201, 201, 201]);
    const { rows } = await f.su(
      `SELECT external_account_id FROM connections WHERE kind_id = 'test-fixture'`,
    );
    expect(rows).toEqual([
      { external_account_id: null },
      { external_account_id: null },
      { external_account_id: null },
    ]);
  });

  it('switching to an account another organisation holds is still 409', async () => {
    testFixture.script('held', { externalAccountId: 'account-held' });
    expect((await create(globexAdmin, 'held')).statusCode).toBe(201);
    testFixture.script('export-only', { externalAccountId: null });
    const id = (
      (await create(acmeAdmin, 'export-only')).json() as { connection: { connectionId: string } }
    ).connection.connectionId;
    const patched = await f.call({
      method: 'PATCH',
      url: `/v1/connections/${id}`,
      cookie: acmeAdmin,
      body: { credentials: { token: 'held' } },
    });
    expect(patched.statusCode).toBe(409);
  });

  it('the scheduler never queues one, and Sync now answers 409', async () => {
    const exportOnly = await f.connection('acme', { account: null, nextCheckAt: null });
    const withAccount = await f.connection('acme', { nextCheckAt: null });
    const scheduler = startIngestionScheduler(f.ingestion, { runAtStart: false });
    try {
      await scheduler.tick();
    } finally {
      scheduler.stop();
    }
    const queued = (
      await f.su(
        `SELECT data->'payload'->>'connectionId' AS id FROM pgboss.job WHERE name = 'connection.sync'`,
      )
    ).rows.map((r) => r.id);
    expect(queued).toContain(withAccount);
    expect(queued).not.toContain(exportOnly);
    const now = await f.call({
      method: 'POST',
      url: `/v1/connections/${exportOnly}/sync`,
      cookie: acmeAdmin,
    });
    expect(now.statusCode).toBe(409);
    expect((now.json() as { detail: string }).detail).toBe(
      'this connection imports export files only',
    );
    // Without exportImport on the kind, a null account is synced as before.
    testFixture.setExportImport(undefined);
    expect(
      (
        await f.call({
          method: 'POST',
          url: `/v1/connections/${exportOnly}/sync`,
          cookie: acmeAdmin,
        })
      ).statusCode,
    ).toBe(202);
  });
});
