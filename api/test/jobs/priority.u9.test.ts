import type PgBoss from 'pg-boss';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshDatabase, type TestDb } from '../../../test/postgres.ts';
import { createTestQueue, seedOrganisations, type Seeded } from '../../../test/fixtures.ts';
import { createDb, type Db } from '../../src/db/pool.ts';
import { withOrganisation } from '../../src/db/with-organisation.ts';
import { createJobQueue, startBoss, type JobQueue } from '../../src/jobs/job-queue.ts';

const TYPE = 'u9.priority-job';

/** U9 plan Step 3 (performance design PD1): `enqueue` passes `priority` through to pg-boss. */
describe('JobQueue priority', () => {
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
    boss = await startBoss(t.url('ce_api'), 2);
    queue = createJobQueue(boss);
  });
  afterAll(async () => {
    await boss?.stop({ graceful: false, wait: true });
    await db?.destroy();
    await t?.close();
  });

  const enqueue = (n: number, priority?: number) =>
    withOrganisation(db, s.acme.organisationId, (trx) =>
      queue.enqueue(trx, TYPE, { n }, priority === undefined ? {} : { priority }),
    );

  it('stores the priority given, and 0 without one', async () => {
    const low = await enqueue(1);
    const high = await enqueue(2, 2540);
    const { rows } = await t
      .pool('superuser')
      .query(`SELECT id::text, priority FROM pgboss.job WHERE name = $1`, [TYPE]);
    const byId = new Map(rows.map((r) => [`${TYPE}/${r.id}`, r.priority]));
    expect(byId.get(low)).toBe(0);
    expect(byId.get(high)).toBe(2540);
  });

  it('hands out the higher priority first', async () => {
    await t.pool('superuser').query(`DELETE FROM pgboss.job WHERE name = $1`, [TYPE]);
    await enqueue(10, 1);
    await enqueue(20, 9);
    const [first] = await queue.take([TYPE], 1);
    expect(first?.payload).toEqual({ n: 20 });
  });
});
