import type PgBoss from 'pg-boss';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { freshDatabase, type TestDb } from '../../../test/postgres.ts';
import { createTestQueue, seedOrganisations, type Seeded } from '../../../test/fixtures.ts';
import { createDb, type Db } from '../../src/db/pool.ts';
import { withOrganisation } from '../../src/db/with-organisation.ts';
import { createJobQueue, startBoss, type Job, type JobQueue } from '../../src/jobs/job-queue.ts';
import { createRunner, DeferError } from '../../src/jobs/runner.ts';

const TYPE = 'u8.defer-job';

const job = (over: Partial<Job> = {}): Job => ({
  jobId: `${TYPE}/1`,
  organisationId: '11111111-1111-4111-8111-111111111111',
  type: TYPE,
  version: 1,
  payload: {},
  attempts: 1,
  maxAttempts: 3,
  createdAt: new Date(),
  runAfter: new Date(),
  ...over,
});

/** Review follow-up (NFR design, deferring a busy sync): the runner's DeferError branch. */
describe('runner DeferError', () => {
  it('calls queue.defer with the time and reason, and neither complete nor fail', async () => {
    const until = new Date(Date.now() + 30_000);
    const handed = [job()];
    const queue = {
      take: vi.fn(async () => handed.splice(0)),
      complete: vi.fn(async () => undefined),
      fail: vi.fn(async () => undefined),
      defer: vi.fn(async () => undefined),
    } as unknown as JobQueue;
    const results: string[] = [];
    const runner = createRunner({
      queue,
      handlers: {
        [TYPE]: async () => {
          throw new DeferError(until, 'busy');
        },
      },
      metrics: { attempts: { inc: ({ result }) => void results.push(result) } },
      pollIntervalMs: 5,
    });
    runner.start();
    await vi.waitFor(() => expect(queue.defer).toHaveBeenCalled());
    await runner.stop();
    expect(queue.defer).toHaveBeenCalledWith(`${TYPE}/1`, until, 'busy');
    expect(queue.complete).not.toHaveBeenCalled();
    expect(queue.fail).not.toHaveBeenCalled();
    expect(results).toEqual(['deferred']);
  });

  describe('on the real queue', () => {
    let t: TestDb;
    let s: Seeded;
    let db: Db;
    let boss: PgBoss;
    let queue: JobQueue;

    beforeAll(async () => {
      t = await freshDatabase();
      s = await seedOrganisations(t);
      await createTestQueue(t, TYPE);
      db = createDb(t.url('ce_api'));
      boss = await startBoss(t.url('ce_worker'), 2);
      queue = createJobQueue(boss);
    });
    afterAll(async () => {
      await boss?.stop({ graceful: false, wait: true });
      await db?.destroy();
      await t?.close();
    });

    it('runs the job again after `until`, with its attempt count unchanged', async () => {
      await withOrganisation(db, s.acme.organisationId, (trx) =>
        queue.enqueue(trx, TYPE, { n: 1 }),
      );
      const seen: { attempts: number; at: number }[] = [];
      const deferredAt: number[] = [];
      const runner = createRunner({
        queue,
        handlers: {
          [TYPE]: async (j) => {
            seen.push({ attempts: j.attempts, at: Date.now() });
            if (seen.length === 1) {
              deferredAt.push(Date.now() + 400);
              throw new DeferError(new Date(deferredAt[0]!), 'busy');
            }
          },
        },
        metrics: { attempts: { inc: () => undefined } },
        pollIntervalMs: 50,
        batchSize: 1,
      });
      runner.start();
      await vi.waitFor(() => expect(seen).toHaveLength(2), { timeout: 10_000, interval: 50 });
      await runner.stop();
      expect(seen.map((x) => x.attempts)).toEqual([1, 1]);
      expect(seen[1]!.at).toBeGreaterThanOrEqual(deferredAt[0]! - 50);
      const { rows } = await t
        .pool('superuser')
        .query(`SELECT state FROM pgboss.job WHERE name = $1`, [TYPE]);
      expect(rows.map((r) => r.state)).toEqual(['completed']);
    });
  });
});
