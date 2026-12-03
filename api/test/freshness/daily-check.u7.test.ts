import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Registry } from 'prom-client';
import { createDb } from '../../src/db/pool.ts';
import { withOrganisation } from '../../src/db/with-organisation.ts';
import type { Notify } from '../../src/deps.ts';
import { createDailyCheck, remindItem } from '../../src/freshness/daily-check.ts';
import { createFreshnessMetrics } from '../../src/freshness/metrics.ts';
import { bindKnowledgeGraphMetrics } from '../../src/knowledge-graph/index.ts';
import { createApiMetrics } from '../../src/metrics.ts';
import type { OrgName } from '../u2-fixture.ts';
import { u7Fixture, type U7Fixture } from '../notifications/setup.ts';

const DAY = 86_400_000;
const daysAgo = (n: number) => new Date(Date.now() - n * DAY);
const dateOf = (d: Date) => d.toISOString().slice(0, 10);

/** W1 (BR1.1 to BR1.5; NFR4.2, NFR10.1 to NFR10.7, NFR13.1): the freshness.daily-check job. */
describe('daily check', () => {
  let f: U7Fixture;
  let registry: Registry;
  let apiMetrics: ReturnType<typeof createApiMetrics>;
  let logs: Record<string, unknown>[];

  beforeAll(async () => {
    f = await u7Fixture();
    apiMetrics = createApiMetrics();
    bindKnowledgeGraphMetrics(apiMetrics);
  });
  afterAll(() => f.close());
  beforeEach(async () => {
    await f.reset();
    // Only the items a test makes stale are stale.
    await f.su(`UPDATE items SET last_reviewed_at = now()`);
    registry = new Registry();
    logs = [];
  });

  /** Runs one job; `now` defaults to the real clock, `key` to the first attempt's. */
  function run(
    o: {
      org?: OrgName;
      runDate?: string;
      now?: () => Date;
      budgetMs?: number;
      key?: string;
      notify?: Notify;
      db?: typeof f.db;
      payload?: object;
    } = {},
  ) {
    const now = o.now ?? (() => new Date());
    const runDate = o.runDate ?? dateOf(now());
    return createDailyCheck({
      db: o.db ?? f.db,
      queue: f.queue,
      notify: o.notify ?? f.notify,
      metrics: createFreshnessMetrics(registry),
      log: (line) => void logs.push(line),
      now,
      ...(o.budgetMs !== undefined ? { budgetMs: o.budgetMs } : {}),
    })({
      organisationId: f.orgId(o.org ?? 'acme'),
      payload: o.payload ?? { runDate },
      idempotencyKey: o.key ?? `freshness:${runDate}`,
    });
  }
  const stale = (org: OrgName = 'acme', fields: Parameters<U7Fixture['item']>[1] = {}) =>
    f.item(org, { approvedAt: daysAgo(31), reviewPeriodDays: 30, title: 'Stale rule', ...fields });
  const reminders = async (itemId: string) =>
    (
      await f.su(`SELECT run_date::text AS d FROM reminder_log WHERE item_id = $1 ORDER BY 1`, [
        itemId,
      ])
    ).rows.map((r) => r.d as string);
  const approvers = async (org: OrgName = 'acme') =>
    (
      await f.su(
        `SELECT id FROM "user" WHERE organisation_id = $1 AND status = 'active' AND role IN ('Approver', 'Admin') ORDER BY id`,
        [f.orgId(org)],
      )
    ).rows.map((r) => r.id as string);
  const counter = async (name: string, labels: Record<string, string> = {}) =>
    (await registry.getMetricsAsJSON())
      .find((m) => m.name === name)
      ?.values.filter((v) => Object.entries(labels).every(([k, l]) => v.labels[k] === l))
      .reduce((s, v) => s + v.value, 0) ?? 0;

  it('AC5.2.1: a 30-day item reviewed 31 days ago reminds its owner in the inbox and by one email', async () => {
    const owner = await f.addPerson('acme', 'Contributor');
    const item = await stale('acme', { owners: [{ kind: 'user', ref_id: owner.id }] });
    await run();
    const written = await f.notifications({ subjectId: item.itemId });
    expect(written).toMatchObject([
      { recipientId: owner.id, kind: 'item-stale', emailQueued: true, runDate: dateOf(new Date()) },
    ]);
    expect(await f.jobs('email.send')).toEqual([
      {
        organisationId: f.orgId('acme'),
        payload: { kind: 'notification', subjectId: written[0]!.notificationId },
      },
    ]);
    expect(await reminders(item.itemId)).toEqual([dateOf(new Date())]);
  });

  it('AC5.2.2: an unowned stale item reminds the Approvers and Admins plus its agent owners', async () => {
    const gone = await f.addPerson('acme', 'Contributor');
    const bot = await f.serviceAccount('acme');
    await f.su(`UPDATE "user" SET status = 'deactivated' WHERE id = $1`, [gone.id]);
    const item = await stale('acme', {
      owners: [
        { kind: 'user', ref_id: gone.id },
        { kind: 'agent', ref_id: bot },
      ],
    });
    await run();
    const to = (await f.notifications({ subjectId: item.itemId })).map((n) => n.recipientId);
    expect(to.sort()).toEqual([...(await approvers()), bot].sort());
    // The agent gets the inbox entry only.
    expect(
      (await f.notifications({ recipientId: bot })).every((n) => n.emailQueued === false),
    ).toBe(true);
  });

  it('AC5.2.3: an item within its period is not reminded; group owners are expanded to active members', async () => {
    const within = await f.item('acme', { approvedAt: daysAgo(29), reviewPeriodDays: 30 });
    const member = await f.addPerson('acme', 'Contributor');
    const left = await f.addPerson('acme', 'Contributor');
    await f.su(`UPDATE "user" SET status = 'deactivated' WHERE id = $1`, [left.id]);
    const group = await f.group('acme', [member.id, left.id]);
    const owned = await stale('acme', { owners: [{ kind: 'group', ref_id: group }] });
    await run();
    expect(await f.notifications({ subjectId: within.itemId })).toEqual([]);
    expect(await reminders(within.itemId)).toEqual([]);
    expect((await f.notifications({ subjectId: owned.itemId })).map((n) => n.recipientId)).toEqual([
      member.id,
    ]);
  });

  it('reminds again after 7 days and not before; a confirmation starts a new cycle', async () => {
    const owner = await f.addPerson('acme', 'Contributor');
    const item = await stale('acme', { owners: [{ kind: 'user', ref_id: owner.id }] });
    const t0 = Date.now();
    const at = (days: number) => () => new Date(t0 + days * DAY);
    // Notices are once per UTC day of the database clock: move earlier ones back a week.
    const ageNotices = () => f.su(`UPDATE notifications SET created_on = created_on - 7`);
    await run({ now: at(0) });
    await ageNotices();
    await run({ now: at(3) });
    await run({ now: at(6) });
    expect(await reminders(item.itemId)).toEqual([dateOf(at(0)())]);
    await run({ now: at(7) });
    expect(await reminders(item.itemId)).toEqual([dateOf(at(0)()), dateOf(at(7)())]);
    expect(await f.notifications({ subjectId: item.itemId })).toHaveLength(2);
    // A newer review (still stale) is a new cycle: reminded the next day.
    await f.su(
      `UPDATE items SET last_reviewed_at = last_reviewed_at + interval '1 hour' WHERE item_id = $1`,
      [item.itemId],
    );
    await ageNotices();
    await run({ now: at(8) });
    expect(await reminders(item.itemId)).toHaveLength(3);
  });

  it('two runs for the same organisation and date at once give one reminder per item; a rerun reminds no one', async () => {
    const owner = await f.addPerson('acme', 'Contributor');
    const items = [
      await stale('acme', { owners: [{ kind: 'user', ref_id: owner.id }] }),
      await stale('acme', { owners: [{ kind: 'user', ref_id: owner.id }] }),
      await stale('acme', { owners: [{ kind: 'user', ref_id: owner.id }] }),
    ];
    await Promise.all([run(), run()]);
    for (const item of items) {
      expect(await reminders(item.itemId)).toHaveLength(1);
      expect(await f.notifications({ subjectId: item.itemId })).toHaveLength(1);
    }
    expect(await f.jobs('email.send')).toHaveLength(3);
    await run();
    expect(await f.jobs('email.send')).toHaveLength(3);
  });

  it('skips an item archived after the list was read, and one confirmed since', async () => {
    const archived = await stale();
    await f.version('acme', archived, { status: 'archived' });
    const confirmed = await stale();
    await f.su(`UPDATE items SET last_reviewed_at = now() WHERE item_id = $1`, [confirmed.itemId]);
    const runTime = new Date();
    for (const item of [archived, confirmed])
      expect(
        await withOrganisation(f.db, f.orgId('acme'), (trx) =>
          remindItem({ notify: f.notify }, trx, {
            itemId: item.itemId,
            runDate: dateOf(runTime),
            runTime,
          }),
        ),
      ).toEqual({ result: 'skipped', notifications: 0 });
    expect(await f.notifications()).toEqual([]);
  });

  it('counts and logs an item with no recipient and writes no log row for it', async () => {
    // Globex with its only Admin away: an unowned item has no one to remind.
    const admins = await approvers('globex');
    await f.su(`UPDATE "user" SET status = 'deactivated' WHERE id = ANY($1)`, [admins]);
    try {
      const item = await stale('globex', { owners: [{ kind: 'user', ref_id: admins[0]! }] });
      await run({ org: 'globex' });
      expect(await reminders(item.itemId)).toEqual([]);
      expect(logs).toContainEqual(
        expect.objectContaining({ organisationId: f.orgId('globex'), itemId: item.itemId }),
      );
      expect(await counter('ce_freshness_reminders_total', { result: 'no-recipient' })).toBe(1);
      expect(logs.at(-1)).toMatchObject({ noRecipient: 1, reminded: 0 });
    } finally {
      await f.su(`UPDATE "user" SET status = 'active' WHERE id = ANY($1)`, [admins]);
    }
  });

  it('logs a failing item with its code and still reminds the others', async () => {
    const owner = await f.addPerson('acme', 'Contributor');
    const bad = await stale('acme', { owners: [{ kind: 'user', ref_id: owner.id }] });
    const good = await stale('acme', { owners: [{ kind: 'user', ref_id: owner.id }] });
    const failing: Notify = {
      notify: (trx, r, k, ref) =>
        ref === `item:${bad.itemId}`
          ? Promise.reject(Object.assign(new Error('boom'), { code: 'test-failure' }))
          : f.notify.notify(trx, r, k, ref),
    };
    await run({ notify: failing });
    expect(await reminders(bad.itemId)).toEqual([]);
    expect(await reminders(good.itemId)).toHaveLength(1);
    expect(logs).toContainEqual(
      expect.objectContaining({ itemId: bad.itemId, errCode: 'test-failure' }),
    );
    expect(await counter('ce_freshness_reminders_total', { result: 'failed' })).toBe(1);
    expect(await counter('ce_freshness_reminders_total', { result: 'reminded' })).toBe(1);
  });

  it('fails the job, writing nothing, when the stale list cannot be read', async () => {
    await stale();
    // ce_worker has no grant on the knowledge tables.
    const broken = createDb(f.t.url('ce_worker'), 1);
    try {
      await expect(run({ db: broken })).rejects.not.toMatchObject({ retryable: false });
    } finally {
      await broken.destroy();
    }
    expect(await f.notifications()).toEqual([]);
    expect((await f.su('SELECT count(*)::int AS n FROM freshness_runs')).rows[0]!.n).toBe(0);
  });

  it('refuses a runDate other than today or yesterday, and any other payload, without retry', async () => {
    await expect(run({ runDate: dateOf(daysAgo(2)) })).rejects.toMatchObject({ retryable: false });
    await expect(run({ runDate: dateOf(daysAgo(-1)) })).rejects.toMatchObject({
      retryable: false,
    });
    await expect(run({ payload: { runDate: dateOf(new Date()), extra: 1 } })).rejects.toMatchObject(
      { retryable: false },
    );
    await expect(run({ payload: { runDate: 'yesterday' } })).rejects.toMatchObject({
      retryable: false,
    });
    await expect(run({ runDate: dateOf(daysAgo(1)) })).resolves.toBeUndefined();
  });

  it('stops at the deadline, still queues its emails, records itself incomplete and enqueues one follow-up, at most three', async () => {
    const owner = await f.addPerson('acme', 'Contributor');
    for (let i = 0; i < 3; i += 1)
      await stale('acme', { owners: [{ kind: 'user', ref_id: owner.id }] });
    const t0 = Date.now();
    // The clock passes the 50-second bound after the first item.
    const slow = () => {
      let calls = 0;
      return () => new Date(t0 + (calls++ < 2 ? 0 : 60_000));
    };
    const runDate = dateOf(new Date(t0));
    await run({ now: slow(), runDate });
    expect(await f.notifications({ recipientId: owner.id })).toHaveLength(1);
    expect(await f.jobs('email.send')).toHaveLength(1);
    const runs = await f.su(
      `SELECT attempt, complete FROM freshness_runs WHERE organisation_id = $1`,
      [f.orgId('acme')],
    );
    expect(runs.rows).toEqual([{ attempt: 'first', complete: false }]);
    expect((await f.jobs('freshness.daily-check')).map((j) => [j.key, j.payload])).toEqual([
      [`freshness:${runDate}:cont:1`, { runDate }],
    ]);
    expect(logs.at(-1)).toMatchObject({ truncated: true });
    // The third follow-up, cut short too, enqueues nothing more.
    await run({ now: slow(), runDate, key: `freshness:${runDate}:cont:3` });
    expect(await f.jobs('freshness.daily-check')).toHaveLength(1);
    // A follow-up with time enough finishes the date.
    await run({ runDate, key: `freshness:${runDate}:cont:1` });
    expect(await f.notifications({ recipientId: owner.id })).toHaveLength(3);
    const complete = await f.su(
      `SELECT attempt, complete FROM freshness_runs WHERE organisation_id = $1 ORDER BY attempt`,
      [f.orgId('acme')],
    );
    expect(complete.rows).toEqual([
      { attempt: 'cont-1', complete: true },
      { attempt: 'cont-3', complete: false },
      { attempt: 'first', complete: false },
    ]);
  });

  it('12 stale items for one owner give 12 inbox entries, 10 emails and "2 more" on the 10th; a follow-up adds none', async () => {
    const owner = await f.addPerson('acme', 'Contributor');
    for (let i = 0; i < 12; i += 1)
      await stale('acme', {
        approvedAt: daysAgo(31 + i),
        owners: [{ kind: 'user', ref_id: owner.id }],
      });
    await run();
    const mine = await f.notifications({ recipientId: owner.id });
    expect(mine).toHaveLength(12);
    expect(mine.filter((n) => n.emailQueued)).toHaveLength(10);
    expect(mine.filter((n) => n.moreWaiting !== null).map((n) => n.moreWaiting)).toEqual([2]);
    expect(await f.jobs('email.send')).toHaveLength(10);
    expect(await counter('ce_notification_emails_capped_total')).toBe(2);
    const runDate = dateOf(new Date());
    await run({ runDate, key: `freshness:${runDate}:cont:1` });
    expect(await f.jobs('email.send')).toHaveLength(10);
    const after = await f.notifications({ recipientId: owner.id });
    expect(after.filter((n) => n.moreWaiting !== null).map((n) => n.moreWaiting)).toEqual([2]);
  });

  it('records a complete run, refreshes U3 gauges, moves the metrics and logs no title or email address', async () => {
    const owner = await f.addPerson('acme', 'Contributor', `secret-person@acme.example`);
    await stale('acme', {
      title: 'Zeppelin hangar rule',
      owners: [{ kind: 'user', ref_id: owner.id }],
    });
    await run();
    const runs = await f.su(
      `SELECT attempt, complete FROM freshness_runs WHERE organisation_id = $1`,
      [f.orgId('acme')],
    );
    expect(runs.rows).toEqual([{ attempt: 'first', complete: true }]);
    const gauges = await apiMetrics.registry.getMetricsAsJSON();
    const staleGauge = gauges
      .find((m) => m.name === 'ce_kg_stale_items')
      ?.values.find((v) => v.labels.organisation_id === f.orgId('acme'));
    expect(staleGauge?.value).toBe(1);
    expect(await counter('ce_freshness_reminders_total', { result: 'reminded' })).toBe(1);
    const duration = (await registry.getMetricsAsJSON()).find(
      (m) => m.name === 'ce_freshness_check_duration_seconds',
    );
    expect(
      (duration?.values as { metricName?: string; value: number }[] | undefined)?.find((v) =>
        v.metricName?.endsWith('_count'),
      )?.value,
    ).toBe(1);
    expect(
      (await registry.getMetricsAsJSON()).every((m) =>
        m.values.every((v) => !('organisation_id' in v.labels)),
      ),
    ).toBe(true);
    expect(logs.at(-1)).toMatchObject({
      organisationId: f.orgId('acme'),
      checked: 1,
      reminded: 1,
      notifications: 1,
      emails: 1,
      noRecipient: 0,
      truncated: false,
    });
    const text = JSON.stringify(logs);
    expect(text).not.toContain('Zeppelin');
    expect(text).not.toContain('secret-person');
  });
});
