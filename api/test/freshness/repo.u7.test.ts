import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  hasRunOn,
  insertReminderLog,
  latestReminderRunDate,
  queuedEmailCount,
  recipientsWithUnemailed,
  setRunDate,
  unemailedReminders,
  upsertRun,
} from '../../src/freshness/repo.ts';
import { insertNotification } from '../../src/notifications/repo.ts';
import { kgFixture, type KgFixture } from '../kg-fixture.ts';

const DAY = 86_400_000;
const daysAgo = (n: number) => new Date(Date.now() - n * DAY);

/** U7 ReminderLog and FreshnessRun data access, and the reminder rows behind the email cap. */
describe('freshness repository', () => {
  let f: KgFixture;
  let owner: string;

  beforeAll(async () => {
    f = await kgFixture();
    owner = f.s.acme.ownerId;
  });
  afterAll(() => f.close());
  beforeEach(async () => {
    await f.su('DELETE FROM notifications');
    await f.su('DELETE FROM reminder_log');
    await f.su('DELETE FROM freshness_runs');
  });

  it('reports whether a reminder-log row was new, copying the review time from the item', async () => {
    const item = await f.item('acme', { approvedAt: daysAgo(40), reviewPeriodDays: 30 });
    const log = () =>
      f.inOrg('acme', (trx) =>
        insertReminderLog(trx, { itemId: item.itemId, runDate: '2026-06-01', recipientCount: 2 }),
      );
    expect(await log()).toBe(true);
    expect(await log()).toBe(false);
    const { rows } = await f.su(
      `SELECT r.reviewed_at = i.last_reviewed_at AS same, r.recipient_count FROM reminder_log r JOIN items i USING (item_id)`,
    );
    expect(rows).toEqual([{ same: true, recipient_count: 2 }]);
  });

  it("finds the latest reminder for the item's current review time only", async () => {
    const item = await f.item('acme', { approvedAt: daysAgo(40), reviewPeriodDays: 30 });
    expect(await f.inOrg('acme', (trx) => latestReminderRunDate(trx, item.itemId))).toBeNull();
    for (const runDate of ['2026-06-01', '2026-06-08'])
      await f.inOrg('acme', (trx) =>
        insertReminderLog(trx, { itemId: item.itemId, runDate, recipientCount: 1 }),
      );
    expect(await f.inOrg('acme', (trx) => latestReminderRunDate(trx, item.itemId))).toBe(
      '2026-06-08',
    );
    // A new review starts a new cycle: the old rows no longer count.
    await f.su(`UPDATE items SET last_reviewed_at = now() WHERE item_id = $1`, [item.itemId]);
    expect(await f.inOrg('acme', (trx) => latestReminderRunDate(trx, item.itemId))).toBeNull();
  });

  it('upserts the run row on date and attempt, and says whether a date has a row', async () => {
    expect(await f.inOrg('acme', (trx) => hasRunOn(trx, '2026-06-01'))).toBe(false);
    await f.inOrg('acme', (trx) =>
      upsertRun(trx, { runDate: '2026-06-01', attempt: 'first', complete: false }),
    );
    await f.inOrg('acme', (trx) =>
      upsertRun(trx, { runDate: '2026-06-01', attempt: 'first', complete: true }),
    );
    expect(await f.inOrg('acme', (trx) => hasRunOn(trx, '2026-06-01'))).toBe(true);
    expect(await f.inOrg('globex', (trx) => hasRunOn(trx, '2026-06-01'))).toBe(false);
    const { rows } = await f.su('SELECT attempt, complete FROM freshness_runs');
    expect(rows).toEqual([{ attempt: 'first', complete: true }]);
  });

  it("returns a recipient's not-yet-emailed reminders of a date oldest due first, and counts those queued", async () => {
    // Due 10, 3 and 20 days ago.
    const items = [
      await f.item('acme', { approvedAt: daysAgo(40), reviewPeriodDays: 30 }),
      await f.item('acme', { approvedAt: daysAgo(33), reviewPeriodDays: 30 }),
      await f.item('acme', { approvedAt: daysAgo(50), reviewPeriodDays: 30 }),
    ];
    const ids: string[] = [];
    for (const item of items) {
      const id = (await f.inOrg('acme', async (trx) => {
        const n = await insertNotification(trx, {
          recipientId: owner,
          kind: 'item-stale',
          subjectType: 'item',
          subjectId: item.itemId,
        });
        await setRunDate(trx, n!, '2026-06-01');
        return n;
      }))!;
      ids.push(id);
    }
    expect(await f.inOrg('acme', (trx) => unemailedReminders(trx, owner, '2026-06-01'))).toEqual([
      ids[2],
      ids[0],
      ids[1],
    ]);
    expect(await f.inOrg('acme', (trx) => unemailedReminders(trx, owner, '2026-06-02'))).toEqual(
      [],
    );
    expect(await f.inOrg('acme', (trx) => recipientsWithUnemailed(trx, '2026-06-01'))).toEqual([
      owner,
    ]);
    expect(await f.inOrg('acme', (trx) => queuedEmailCount(trx, owner, '2026-06-01'))).toBe(0);
    await f.su('UPDATE notifications SET email_queued_at = now() WHERE notification_id = $1', [
      ids[2],
    ]);
    expect(await f.inOrg('acme', (trx) => queuedEmailCount(trx, owner, '2026-06-01'))).toBe(1);
    expect(await f.inOrg('acme', (trx) => unemailedReminders(trx, owner, '2026-06-01'))).toEqual([
      ids[0],
      ids[1],
    ]);
    // Organisation B sees none of it.
    expect(await f.inOrg('globex', (trx) => recipientsWithUnemailed(trx, '2026-06-01'))).toEqual(
      [],
    );
  });
});
