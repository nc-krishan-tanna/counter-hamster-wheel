import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TEST_FIXTURE_KIND } from '@ce/connectors/test-fixture/index';
import { hitLimit, LIMITS } from '../../src/access/rate-limits.ts';
import { startIngestionScheduler } from '../../src/ingestion/index.ts';
import { u8Api, type U8Api } from './harness.ts';

const MINUTE = 60_000;

/** W5 (BR3.1, BR3.2, BR6.4; NFR4.8; security design step 7): the per-minute api timer. */
describe('ingestion scheduler', () => {
  let f: U8Api;
  let scheduler: ReturnType<typeof startIngestionScheduler>;

  beforeAll(async () => {
    f = await u8Api();
    scheduler = startIngestionScheduler(f.ingestion, { runAtStart: false });
  });
  afterAll(async () => {
    scheduler.stop();
    await f.close();
  });
  beforeEach(async () => {
    await f.resetIngestion();
    f.clock.now = new Date('2026-12-01T10:00:00Z');
  });

  const syncJobs = async () => (await f.jobs('connection.sync')).map((j) => j.payload.connectionId);
  const at = (ms: number) => {
    f.clock.now = new Date(f.clock.now.getTime() + ms);
  };
  async function runOnce(id: string) {
    const start = await f.ingestion.sync.start(f.s.acme.organisationId, id, 'scheduled');
    if (start.action !== 'run') throw new Error(start.action);
    await f.ingestion.sync.finish(f.s.acme.organisationId, start.syncRunId, {
      documentsSeen: 0,
      documentsFetched: 0,
      documentsChanged: 0,
      documentsSkipped: 0,
      failure: null,
      continue: false,
    });
  }

  it('queues due connections only: every 2 minutes without push, every 15 with push', async () => {
    const plain = await f.connect('acme', `t-${randomUUID()}`);
    const pushed = await f.connect('acme', `t-${randomUUID()}`);
    await f.su(`UPDATE connections SET push_active = true WHERE connection_id = $1`, [pushed]);
    await scheduler.tick();
    expect((await syncJobs()).sort()).toEqual([plain, pushed].sort());
    // A pending request is not queued twice.
    await scheduler.tick();
    expect(await syncJobs()).toHaveLength(2);
    await runOnce(plain);
    await runOnce(pushed);
    await f.su(`DELETE FROM pgboss.job WHERE name = 'connection.sync'`);
    at(MINUTE);
    await scheduler.tick();
    expect(await syncJobs()).toEqual([]);
    at(MINUTE);
    await scheduler.tick();
    expect(await syncJobs()).toEqual([plain]);
    at(13 * MINUTE);
    await scheduler.tick();
    expect((await syncJobs()).sort()).toEqual([plain, pushed].sort());
  });

  it('two timers ticking together queue one job', async () => {
    const id = await f.connect('acme', `t-${randomUUID()}`);
    const other = startIngestionScheduler(f.ingestion, { runAtStart: false });
    try {
      await Promise.all([scheduler.tick(), other.tick(), scheduler.tick()]);
    } finally {
      other.stop();
    }
    expect(await syncJobs()).toEqual([id]);
  });

  it('skips built-in kinds and connections failed for access', async () => {
    const failed = await f.connect('acme', `t-${randomUUID()}`);
    await f.su(
      `UPDATE connections SET health = 'failed', failure_kind = 'access' WHERE connection_id = $1`,
      [failed],
    );
    await scheduler.tick();
    const queued = await syncJobs();
    expect(queued).not.toContain(failed);
    expect(queued).not.toContain(await f.uploadConnection('acme'));
    expect(queued).toEqual([]);
  });

  it('queues push setup when push is missing, or expires within 24 hours and was not requested in the last hour', async () => {
    const missing = await f.connect('acme', `t-${randomUUID()}`);
    const expiring = await f.connect('acme', `t-${randomUUID()}`);
    const fresh = await f.connect('acme', `t-${randomUUID()}`);
    for (const [id, hours] of [
      [expiring, 2],
      [fresh, 48],
    ] as const) {
      await f.su(`UPDATE connections SET push_active = true WHERE connection_id = $1`, [id]);
      await f.su(
        `INSERT INTO push_subscriptions (connection_id, organisation_id, token_hash, provider_subscription_id, expires_at) VALUES ($1, $2, $3, 'sub', $4)`,
        [
          id,
          f.s.acme.organisationId,
          randomUUID(),
          new Date(f.clock.now.getTime() + hours * 3_600_000),
        ],
      );
    }
    await scheduler.tick();
    const setups = async () =>
      (await f.jobs('connection.push-setup')).map((j) => j.payload.connectionId);
    expect((await setups()).sort()).toEqual([missing, expiring].sort());
    // Asked again only once the last request is over an hour old.
    await f.su(`UPDATE connections SET push_setup_pending = false`);
    at(30 * MINUTE);
    await scheduler.tick();
    expect(await setups()).toHaveLength(2);
    at(31 * MINUTE);
    await scheduler.tick();
    expect(await setups()).toHaveLength(4);
  });

  it('queues no webhook push setup when the install has no public address', async () => {
    const noPublic = await u8Api({ callbackBase: null, garage: false });
    try {
      await noPublic.resetIngestion();
      await noPublic.connect('acme', `t-${randomUUID()}`);
      await startIngestionScheduler(noPublic.ingestion, { runAtStart: false }).tick();
      expect(await noPublic.jobs('connection.push-setup')).toEqual([]);
    } finally {
      await noPublic.close();
    }
  });

  it('deletes expired text objects and nulls their references', async () => {
    const org = f.s.acme.organisationId;
    const c = await f.connect('acme', `t-${randomUUID()}`);
    const d = await f.document('acme', c);
    const live = await f.document('acme', c);
    const key = `${org}/docs/${d}/1/text`;
    const keep = `${org}/docs/${live}/1/text`;
    await f.store.forOrganisation(org).put(key, 'Generated expired text');
    await f.store.forOrganisation(org).put(keep, 'Generated live text');
    await f.docVersion('acme', d, {
      n: 1,
      textRef: key,
      textExpiresAt: new Date(f.clock.now.getTime() - MINUTE),
    });
    await f.docVersion('acme', live, {
      n: 1,
      textRef: keep,
      textExpiresAt: new Date(f.clock.now.getTime() + MINUTE),
    });
    await scheduler.tick();
    expect(await f.row('source_document_versions', { source_document_id: d })).toMatchObject({
      text_ref: null,
      text_expires_at: null,
    });
    await expect(f.store.forOrganisation(org).get(key)).rejects.toMatchObject({
      code: 'not-found',
    });
    expect((await f.store.forOrganisation(org).get(keep)).toString()).toBe('Generated live text');
  });

  it('queues the daily retention and orphan clean-up once per organisation per date', async () => {
    await scheduler.tick();
    at(MINUTE);
    await scheduler.tick();
    for (const type of ['source.retention', 'source.orphan-cleanup']) {
      const jobs = await f.jobs(type);
      expect(jobs.map((j) => j.organisationId).sort()).toEqual(
        [f.s.acme.organisationId, f.s.globex.organisationId].sort(),
      );
      expect(jobs.every((j) => j.key === `${type}:2026-12-01`)).toBe(true);
    }
    at(24 * 60 * MINUTE);
    await scheduler.tick();
    expect(await f.jobs('source.retention')).toHaveLength(4);
  });

  it('the hourly counter clean-up deletes old windows only', async () => {
    await f.su(`DELETE FROM rate_limit_counters`);
    const now = f.clock.now;
    await hitLimit(
      f.db,
      LIMITS.connectorPushIp,
      '10.0.0.1',
      new Date(now.getTime() - 3 * 86_400_000),
    );
    await hitLimit(f.db, LIMITS.invitation, 'someone', new Date(now.getTime() - 2 * 3_600_000));
    await hitLimit(f.db, LIMITS.connectorKindFailures, TEST_FIXTURE_KIND, now);
    await scheduler.tick();
    const { rows } = await f.su(
      `SELECT window_start FROM rate_limit_counters ORDER BY window_start`,
    );
    expect(rows).toHaveLength(2);
    expect((rows[0]!.window_start as Date).getTime()).toBeGreaterThan(
      now.getTime() - 2 * 86_400_000,
    );
  });
});
