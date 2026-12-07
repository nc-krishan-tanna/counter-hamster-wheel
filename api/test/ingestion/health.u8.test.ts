import { randomUUID } from 'node:crypto';
import { Registry } from 'prom-client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TEST_FIXTURE_KIND } from '@ce/connectors/test-fixture/index';
import { createIngestion } from '../../src/ingestion/index.ts';
import type { FinishBody } from '../../src/ingestion/wire.ts';
import { u8Api, type U8Api } from './harness.ts';

const MINUTE = 60_000;
const passing = (code = 'unavailable', retryAfterSeconds?: number) => ({
  kind: 'passing' as const,
  code,
  message: code,
  ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
});
const ok: FinishBody = {
  documentsSeen: 1,
  documentsFetched: 1,
  documentsChanged: 1,
  documentsSkipped: 0,
  failure: null,
  continue: false,
};

/** BR4.1 to BR4.5, AC1.9.1, AC1.9.2 (Q2, Q3): health, notices, isolation and the per-kind breaker. */
describe('connection health and the breaker', () => {
  let f: U8Api;
  let c: string;

  beforeAll(async () => {
    f = await u8Api({ garage: false });
  });
  afterAll(() => f.close());
  beforeEach(async () => {
    await f.resetIngestion();
    f.clock.now = new Date('2026-12-01T10:00:00Z');
    c = await f.connect('acme', `tok-${randomUUID()}`);
  });

  const org = (name: 'acme' | 'globex' = 'acme') => f.s[name].organisationId;
  /** One whole run through the sync service, with the given outcome. */
  async function sync(
    id: string,
    body: Partial<FinishBody>,
    o: { org?: 'acme' | 'globex'; trigger?: 'scheduled' | 'sync-now' } = {},
  ) {
    const start = await f.ingestion.sync.start(org(o.org), id, o.trigger ?? 'scheduled');
    if (start.action !== 'run') return start.action;
    await f.ingestion.sync.finish(org(o.org), start.syncRunId, { ...ok, ...body });
    return 'run';
  }
  const conn = (id = c) => f.row('connections', { connection_id: id });
  const notices = async (kind: string) =>
    (await f.notifications({ subjectId: c })).filter((n) => n.kind === kind);

  describe('failing', () => {
    it('fails at once on an access failure', async () => {
      await sync(c, { failure: { kind: 'access', code: 'auth-expired', message: 'auth-expired' } });
      expect(await conn()).toMatchObject({
        health: 'failed',
        failure_kind: 'access',
        last_error_code: 'auth-expired',
        failed_since: f.clock.now,
      });
    });

    it('two passing failures leave it retrying; the third in a row fails it', async () => {
      await sync(c, { failure: passing() });
      await sync(c, { failure: passing() });
      expect(await conn()).toMatchObject({ health: 'retrying', consecutive_failures: 2 });
      await sync(c, { failure: passing() });
      expect(await conn()).toMatchObject({
        health: 'failed',
        failure_kind: 'passing',
        consecutive_failures: 3,
      });
    });

    it('counts rate-limited syncs, and the next check honours retry-after', async () => {
      await sync(c, { failure: passing('rate-limited', 3600) });
      const row = await conn();
      expect(row).toMatchObject({ health: 'retrying', last_error_code: 'rate-limited' });
      expect((row!.next_check_at as Date).getTime()).toBe(f.clock.now.getTime() + 3600_000);
    });

    it('a sync where at least 3 documents were fetched and all skipped is a passing failure; one or two skipped are not', async () => {
      await sync(c, {
        documentsFetched: 2,
        documentsSeen: 2,
        documentsSkipped: 2,
        documentsChanged: 0,
      });
      expect((await conn())?.health).toBe('ok');
      await sync(c, {
        documentsFetched: 3,
        documentsSeen: 3,
        documentsSkipped: 3,
        documentsChanged: 0,
      });
      expect(await conn()).toMatchObject({
        health: 'retrying',
        last_error_code: 'all-documents-skipped',
      });
      const runs = await f.su(
        `SELECT outcome FROM sync_runs WHERE connection_id = $1 ORDER BY started_at`,
        [c],
      );
      expect(runs.rows.map((r) => r.outcome)).toEqual(['partial', 'failed']);
    });
  });

  describe('recovering', () => {
    it('one success returns the connection to ok, sets lastSyncAt and clears the error', async () => {
      await sync(c, { failure: { kind: 'access', code: 'auth-expired', message: 'auth-expired' } });
      f.clock.now = new Date(f.clock.now.getTime() + 5 * MINUTE);
      await sync(c, {});
      expect(await conn()).toMatchObject({
        health: 'ok',
        consecutive_failures: 0,
        last_sync_at: f.clock.now,
        failure_kind: null,
        last_error_code: null,
        failed_since: null,
      });
      // Without push the next check is 2 minutes on (BR3.1).
      expect((await conn())!.next_check_at).toEqual(new Date(f.clock.now.getTime() + 2 * MINUTE));
    });
  });

  describe('notifications', () => {
    it('notifies every active Admin once on failure and once on recovery; a repeated failure the same day notifies no one again', async () => {
      const second = await f.addPerson('acme', 'Admin');
      const deactivated = await f.addPerson('acme', 'Admin');
      await f.su(`UPDATE "user" SET status = 'deactivated' WHERE id = $1`, [deactivated.id]);
      const fail = () =>
        sync(c, { failure: { kind: 'access', code: 'auth-expired', message: 'auth-expired' } });
      await fail();
      await fail();
      const failed = await notices('connection-failed');
      expect(failed.map((n) => n.recipientId).sort()).toEqual([f.s.acme.ownerId, second.id].sort());
      expect(failed.every((n) => n.subjectType === 'connection')).toBe(true);
      await sync(c, {});
      expect((await notices('connection-recovered')).map((n) => n.recipientId).sort()).toEqual(
        [f.s.acme.ownerId, second.id].sort(),
      );
      await fail();
      expect(await notices('connection-failed')).toHaveLength(2);
      // Email is on by default for the new kinds.
      expect((await f.jobs('email.send')).length).toBeGreaterThanOrEqual(4);
    });
  });

  describe('isolation', () => {
    it('one failing connection leaves a healthy one syncing on time (AC1.9.1)', async () => {
      const healthy = await f.connect('acme', `tok-${randomUUID()}`);
      await sync(healthy, {});
      const before = await conn(healthy);
      await sync(c, { failure: { kind: 'access', code: 'auth-expired', message: 'auth-expired' } });
      await sync(c, { failure: passing() });
      expect(await conn(healthy)).toEqual(before);
      expect(await sync(healthy, {})).toBe('run');
      expect((await conn(healthy))?.health).toBe('ok');
    });
  });

  describe('per-kind breaker', () => {
    it('opens after 20 passing failures of one kind across organisations in the current and previous windows, for 5 minutes', async () => {
      const acme = await Promise.all(
        Array.from({ length: 10 }, () => f.connect('acme', `t-${randomUUID()}`)),
      );
      const globex = await Promise.all(
        Array.from({ length: 10 }, () => f.connect('globex', `t-${randomUUID()}`)),
      );
      // 10 failures at the end of one 300-second window, 9 at the start of the next: not yet.
      f.clock.now = new Date('2026-12-01T10:04:50Z');
      for (const id of acme) await sync(id, { failure: passing() });
      f.clock.now = new Date('2026-12-01T10:05:10Z');
      for (const id of globex.slice(0, 9))
        await sync(id, { failure: passing() }, { org: 'globex' });
      expect(await f.su(`SELECT * FROM connector_kind_breakers`).then((r) => r.rows)).toEqual([]);
      await sync(globex[9]!, { failure: passing() }, { org: 'globex' });
      const breaker = (
        await f.su(`SELECT open_until FROM connector_kind_breakers WHERE kind_id = $1`, [
          TEST_FIXTURE_KIND,
        ])
      ).rows[0];
      expect(breaker?.open_until).toEqual(new Date(f.clock.now.getTime() + 5 * MINUTE));
    });

    it('while open, syncs are skipped without counting, the list shows providerUnavailable, Sync now still runs, and after open_until syncs run again', async () => {
      await f.su(`INSERT INTO connector_kind_breakers (kind_id, open_until) VALUES ($1, $2)`, [
        TEST_FIXTURE_KIND,
        new Date(f.clock.now.getTime() + 5 * MINUTE),
      ]);
      expect(await sync(c, { failure: passing() })).toBe('skip');
      expect(await conn()).toMatchObject({ consecutive_failures: 0, health: 'waiting-first-sync' });
      const list = await f.inOrg('acme', async (trx) => {
        const { listConnections } = await import('../../src/ingestion/repo.ts');
        return listConnections(trx, f.clock.now);
      });
      expect(list.find((x) => x.connectionId === c)?.providerUnavailable).toBe(true);
      expect(await sync(c, {}, { trigger: 'sync-now' })).toBe('run');
      f.clock.now = new Date(f.clock.now.getTime() + 6 * MINUTE);
      expect(await sync(c, {})).toBe('run');
    });

    it('access failures never count toward the breaker', async () => {
      for (let i = 0; i < 25; i += 1) {
        const id = await f.connect('acme', `t-${randomUUID()}`);
        await sync(id, {
          failure: { kind: 'access', code: 'auth-expired', message: 'auth-expired' },
        });
      }
      expect(await f.su(`SELECT * FROM connector_kind_breakers`).then((r) => r.rows)).toEqual([]);
    });
  });

  describe('unavailable kind', () => {
    it('a refused kind fails its active connections with connector-unavailable and its reason', async () => {
      const refusing = createIngestion({
        ...f.ingestion.core,
        // Its own registry: one registry holds each U8 metric once.
        registry: new Registry(),
        connectors: {
          available: [],
          refused: [{ kindId: TEST_FIXTURE_KIND, reason: 'the operation listChanges is missing' }],
        },
        log: () => undefined,
      });
      const disabled = await f.connect('acme', `t-${randomUUID()}`);
      await f.su(`UPDATE connections SET state = 'disabled' WHERE connection_id = $1`, [disabled]);
      await refusing.registerKinds();
      expect(await conn()).toMatchObject({
        health: 'failed',
        failure_kind: 'connector-unavailable',
        last_error_message: 'the operation listChanges is missing',
      });
      expect((await conn(disabled))?.health).toBe('waiting-first-sync');
      expect(await f.row('connector_kinds', { kind_id: TEST_FIXTURE_KIND })).toMatchObject({
        status: 'refused',
        refused_reason: 'the operation listChanges is missing',
      });
      expect(await notices('connection-failed')).not.toEqual([]);
      // The scheduler waits for an Admin: it never picks a connector-unavailable connection.
      await f.ingestion.registerKinds();
      expect((await f.row('connector_kinds', { kind_id: TEST_FIXTURE_KIND }))?.status).toBe(
        'available',
      );
    });

    it('a kind no longer in the registry becomes refused as no longer installed', async () => {
      await f.kind('retired-kind');
      await f.ingestion.registerKinds();
      expect(await f.row('connector_kinds', { kind_id: 'retired-kind' })).toMatchObject({
        status: 'refused',
        refused_reason: 'no longer installed',
      });
    });
  });
});
