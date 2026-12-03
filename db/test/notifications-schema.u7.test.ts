import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshDatabase, type TestDb } from '../../test/postgres.ts';
import { seedOrganisations, type Seeded } from '../../test/fixtures.ts';

/**
 * U7 entities.md (Notification, NotificationPreference, ReminderLog, FreshnessRun), NFR design Q2,
 * NFR13.2, NFR14.1: the four tables, their keys and checks, and the overdue count.
 */
describe('U7 notification and freshness tables', () => {
  let t: TestDb;
  let s: Seeded;
  const TABLES = ['notifications', 'notification_preferences', 'reminder_log', 'freshness_runs'];

  beforeAll(async () => {
    t = await freshDatabase();
    s = await seedOrganisations(t);
  });
  afterAll(() => t.close());

  const su = (text: string, params: unknown[] = []) => t.pool('superuser').query(text, params);

  async function asRole(
    role: 'ce_api' | 'ce_worker' | 'ce_system',
    organisationId: string,
    text: string,
    params: unknown[] = [],
  ) {
    const client = await t.pool(role).connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.organisation_id', $1, true)", [organisationId]);
      return await client.query(text, params);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  }

  const notification = (
    org: string,
    o: { recipient?: string; kind?: string; subjectType?: string; createdOn?: string } = {},
  ) =>
    su(
      `INSERT INTO notifications (organisation_id, recipient_id, kind, subject_type, subject_id${o.createdOn ? ', created_on' : ''})
       VALUES ($1, $2, $3, $4, $5${o.createdOn ? ', $6' : ''}) RETURNING notification_id`,
      [
        org,
        o.recipient ?? s.acme.ownerId,
        o.kind ?? 'item-stale',
        o.subjectType ?? 'item',
        '11111111-1111-4111-8111-111111111111',
        ...(o.createdOn ? [o.createdOn] : []),
      ],
    );

  it('creates the four tables with row-level security on', async () => {
    const { rows } = await su(
      `SELECT tablename, rowsecurity FROM pg_tables WHERE schemaname = 'public' AND tablename = ANY($1) ORDER BY tablename`,
      [TABLES],
    );
    expect(rows).toEqual([...TABLES].sort().map((tablename) => ({ tablename, rowsecurity: true })));
  });

  it("hides A's rows from organisation B as ce_api, and B cannot write them", async () => {
    const acme = s.acme.organisationId;
    const itemId = randomUUID();
    await notification(acme, { recipient: s.acme.contributorId });
    await su(
      `INSERT INTO notification_preferences (organisation_id, user_id, kind, email) VALUES ($1, $2, 'item-stale', false)`,
      [acme, s.acme.contributorId],
    );
    await su(
      `INSERT INTO reminder_log (organisation_id, item_id, run_date, reviewed_at, recipient_count) VALUES ($1, $2, '2026-01-01', now(), 1)`,
      [acme, itemId],
    );
    await su(
      `INSERT INTO freshness_runs (organisation_id, run_date, attempt, finished_at, complete) VALUES ($1, '2026-01-01', 'first', now(), true)`,
      [acme],
    );
    for (const table of TABLES) {
      expect((await asRole('ce_api', acme, `SELECT 1 FROM ${table}`)).rowCount).toBeGreaterThan(0);
      expect(
        (await asRole('ce_api', s.globex.organisationId, `SELECT 1 FROM ${table}`)).rows,
      ).toEqual([]);
    }
    const marked = await asRole(
      'ce_api',
      s.globex.organisationId,
      `UPDATE notifications SET read_at = now() WHERE organisation_id = $1`,
      [acme],
    );
    expect(marked.rowCount).toBe(0);
    await expect(
      asRole(
        'ce_api',
        s.globex.organisationId,
        `INSERT INTO reminder_log (organisation_id, item_id, run_date, reviewed_at, recipient_count) VALUES ($1, $2, '2026-01-02', now(), 1)`,
        [acme, itemId],
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('lets ce_api write in its own organisation and gives ce_worker no access', async () => {
    const acme = s.acme.organisationId;
    await expect(
      asRole(
        'ce_api',
        acme,
        `INSERT INTO freshness_runs (organisation_id, run_date, attempt, finished_at, complete) VALUES ($1, '2026-02-01', 'cont-1', now(), false)`,
        [acme],
      ),
    ).resolves.toMatchObject({ rowCount: 1 });
    for (const table of TABLES)
      await expect(asRole('ce_worker', acme, `SELECT 1 FROM ${table}`)).rejects.toMatchObject({
        code: '42501',
      });
  });

  it('refuses a second notification with the same recipient, kind, subject and UTC day, not one on the next day', async () => {
    const org = s.globex.organisationId;
    await notification(org, { recipient: s.globex.ownerId, createdOn: '2026-03-01' });
    await expect(
      notification(org, { recipient: s.globex.ownerId, createdOn: '2026-03-01' }),
    ).rejects.toMatchObject({ code: '23505' });
    await expect(
      notification(org, { recipient: s.globex.ownerId, createdOn: '2026-03-02' }),
    ).resolves.toMatchObject({ rowCount: 1 });
  });

  it('sets created_on to the UTC date of created_at', async () => {
    const { rows } = await su(
      `WITH n AS (
         INSERT INTO notifications (organisation_id, recipient_id, kind, subject_type, subject_id)
         VALUES ($1, $2, 'item.unowned', 'item', $3) RETURNING created_at, created_on)
       SELECT (created_at AT TIME ZONE 'UTC')::date = created_on AS same FROM n`,
      [s.acme.organisationId, s.acme.ownerId, randomUUID()],
    );
    expect(rows).toEqual([{ same: true }]);
  });

  it('refuses a second reminder_log row for the same item and date, and a second freshness_runs row for the same date and attempt', async () => {
    const org = s.globex.organisationId;
    const itemId = randomUUID();
    const reminder = () =>
      su(
        `INSERT INTO reminder_log (organisation_id, item_id, run_date, reviewed_at, recipient_count) VALUES ($1, $2, '2026-04-01', now(), 0)`,
        [org, itemId],
      );
    await reminder();
    await expect(reminder()).rejects.toMatchObject({ code: '23505' });
    const run = (attempt: string) =>
      su(
        `INSERT INTO freshness_runs (organisation_id, run_date, attempt, finished_at, complete) VALUES ($1, '2026-04-01', $2, now(), true)`,
        [org, attempt],
      );
    await run('first');
    await expect(run('first')).rejects.toMatchObject({ code: '23505' });
    await expect(run('cont-3')).resolves.toMatchObject({ rowCount: 1 });
  });

  it('refuses an unknown kind, subject type, attempt, a negative recipient count and more_waiting below 1', async () => {
    const org = s.acme.organisationId;
    await expect(notification(org, { kind: 'newsletter' })).rejects.toMatchObject({
      code: '23514',
    });
    await expect(notification(org, { subjectType: 'proposal' })).rejects.toMatchObject({
      code: '23514',
    });
    await expect(
      su(
        `INSERT INTO notification_preferences (organisation_id, user_id, kind) VALUES ($1, $2, 'web-inbox')`,
        [org, s.acme.ownerId],
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      su(
        `INSERT INTO freshness_runs (organisation_id, run_date, attempt, finished_at, complete) VALUES ($1, '2026-05-01', 'cont-4', now(), true)`,
        [org],
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      su(
        `INSERT INTO reminder_log (organisation_id, item_id, run_date, reviewed_at, recipient_count) VALUES ($1, $2, '2026-05-01', now(), -1)`,
        [org, randomUUID()],
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      su(
        `INSERT INTO notifications (organisation_id, recipient_id, kind, subject_type, subject_id, more_waiting) VALUES ($1, $2, 'item-stale', 'item', $3, 0)`,
        [org, s.acme.ownerId, randomUUID()],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  describe('freshness_overdue_organisations()', () => {
    const overdue = async () =>
      Number(
        (await t.pool('ce_system').query('SELECT freshness_overdue_organisations() AS n')).rows[0]
          .n,
      );
    const migratedAgo = (hours: number) =>
      su(`UPDATE kysely_migration SET timestamp = $1 WHERE name = '0017_notifications_freshness'`, [
        new Date(Date.now() - hours * 3_600_000).toISOString(),
      ]);
    const org = async (status: string, hoursOld: number) => {
      const address = `o-${randomUUID().slice(0, 8)}`;
      const { rows } = await su(
        `INSERT INTO organisations (name, address, status, created_at) VALUES ($1, $1, $2, now() - $3 * interval '1 hour') RETURNING organisation_id`,
        [address, status, hoursOld],
      );
      return rows[0].organisation_id as string;
    };

    beforeAll(async () => {
      // The seeded organisations count as old and up to date; the cases below add their own.
      await su(`UPDATE organisations SET created_at = now() - interval '30 days'`);
      for (const o of [s.acme.organisationId, s.globex.organisationId])
        await su(
          `INSERT INTO freshness_runs (organisation_id, run_date, attempt, finished_at, complete) VALUES ($1, current_date, 'first', now() - interval '1 hour', true)`,
          [o],
        );
    });

    it('counts an active organisation over 26 hours old with no complete run in 26 hours', async () => {
      await migratedAgo(48);
      expect(await overdue()).toBe(0);
      const late = await org('active', 30);
      expect(await overdue()).toBe(1);
      // An incomplete run, or a complete one 27 hours ago, does not count as done.
      await su(
        `INSERT INTO freshness_runs (organisation_id, run_date, attempt, finished_at, complete) VALUES ($1, current_date, 'first', now(), false),
                ($1, current_date - 2, 'first', now() - interval '27 hours', true)`,
        [late],
      );
      expect(await overdue()).toBe(1);
      await su(
        `INSERT INTO freshness_runs (organisation_id, run_date, attempt, finished_at, complete) VALUES ($1, current_date, 'cont-1', now(), true)`,
        [late],
      );
      expect(await overdue()).toBe(0);
    });

    it('does not count a new organisation or a suspended one', async () => {
      await migratedAgo(48);
      const before = await overdue();
      await org('active', 2);
      await org('suspended', 100);
      expect(await overdue()).toBe(before);
    });

    it('counts nothing within 26 hours of this migration being applied', async () => {
      await org('active', 300);
      await migratedAgo(48);
      expect(await overdue()).toBeGreaterThan(0);
      await migratedAgo(1);
      expect(await overdue()).toBe(0);
    });

    it('may be called by the system role only', async () => {
      await expect(
        t.pool('ce_api').query('SELECT freshness_overdue_organisations()'),
      ).rejects.toMatchObject({ code: '42501' });
      await expect(
        t.pool('ce_worker').query('SELECT freshness_overdue_organisations()'),
      ).rejects.toMatchObject({ code: '42501' });
    });
  });
});
