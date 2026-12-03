/**
 * ReminderLog and FreshnessRun data access, and the reminder rows behind the email cap (entities.md;
 * BR1.1, BR1.3, BR1.5, BR2.2; NFR10.3). Every statement runs in the caller's `withOrganisation`
 * transaction. Dates travel as `YYYY-MM-DD` text, never through a JS Date.
 */
import { sql } from 'kysely';
import type { FreshnessRunsTable } from '@ce/db/schema';
import type { OrgTransaction } from '../db/with-organisation.ts';
import { currentOrganisation } from '../repo/current-organisation.ts';

export type Attempt = FreshnessRunsTable['attempt'];

/**
 * BR1.5: inserts the item's reminder row for the date; `reviewed_at` is copied from the item's
 * stored value in the database. False when the row already existed (a repeat run).
 */
export async function insertReminderLog(
  trx: OrgTransaction,
  r: { itemId: string; runDate: string; recipientCount: number },
): Promise<boolean> {
  const { rows } = await sql<{ itemId: string }>`
    INSERT INTO reminder_log (organisation_id, item_id, run_date, reviewed_at, recipient_count)
    SELECT ${currentOrganisation()}, i.item_id, ${r.runDate}::date, i.last_reviewed_at, ${r.recipientCount}
      FROM items i WHERE i.item_id = ${r.itemId}::uuid
    ON CONFLICT DO NOTHING
    RETURNING item_id AS "itemId"
  `.execute(trx);
  return rows.length === 1;
}

/** BR1.3: the run date of the item's latest reminder for its current review time, or null. */
export async function latestReminderRunDate(
  trx: OrgTransaction,
  itemId: string,
): Promise<string | null> {
  const { rows } = await sql<{ runDate: string }>`
    SELECT max(r.run_date)::text AS "runDate"
      FROM reminder_log r JOIN items i ON i.item_id = r.item_id
     WHERE r.item_id = ${itemId}::uuid AND r.reviewed_at = i.last_reviewed_at
  `.execute(trx);
  return rows[0]?.runDate ?? null;
}

/** NFR13.2: the run row of one date and attempt; a repeat replaces it. */
export async function upsertRun(
  trx: OrgTransaction,
  r: { runDate: string; attempt: Attempt; complete: boolean },
) {
  await trx
    .insertInto('freshness_runs')
    .values({
      organisation_id: currentOrganisation(),
      run_date: r.runDate,
      attempt: r.attempt,
      finished_at: new Date(),
      complete: r.complete,
    })
    .onConflict((oc) =>
      oc
        .columns(['organisation_id', 'run_date', 'attempt'])
        .doUpdateSet({ finished_at: new Date(), complete: r.complete }),
    )
    .execute();
}

/** W1 step 1: whether the date already has a run row (the start timer skips it). */
export async function hasRunOn(trx: OrgTransaction, runDate: string) {
  const row = await trx
    .selectFrom('freshness_runs')
    .select('attempt')
    .where('run_date', '=', runDate)
    .executeTakeFirst();
  return row !== undefined;
}

/** Marks an `item-stale` notification as part of a run date (the email cap counts by it). */
export async function setRunDate(trx: OrgTransaction, notificationId: string, runDate: string) {
  await trx
    .updateTable('notifications')
    .set({ run_date: runDate })
    .where('notification_id', '=', notificationId)
    .execute();
}

/** W1 step 5: recipients with reminders of the date not yet emailed. */
export async function recipientsWithUnemailed(trx: OrgTransaction, runDate: string) {
  const rows = await trx
    .selectFrom('notifications')
    .select('recipient_id')
    .distinct()
    .where('kind', '=', 'item-stale')
    .where('run_date', '=', runDate)
    .where('email_queued_at', 'is', null)
    .orderBy('recipient_id')
    .execute();
  return rows.map((r) => r.recipient_id);
}

/** NFR10.3: the recipient's unemailed reminders of the date, oldest due first. */
export async function unemailedReminders(
  trx: OrgTransaction,
  recipientId: string,
  runDate: string,
): Promise<string[]> {
  const { rows } = await sql<{ id: string }>`
    SELECT n.notification_id AS id
      FROM notifications n
      JOIN items i ON i.item_id = n.subject_id
      JOIN item_versions v ON v.version_id = i.current_version_id
     WHERE n.recipient_id = ${recipientId} AND n.kind = 'item-stale'
       AND n.run_date = ${runDate}::date AND n.email_queued_at IS NULL
     ORDER BY i.last_reviewed_at + v.review_period_days * interval '1 day', n.notification_id
  `.execute(trx);
  return rows.map((r) => r.id);
}

/**
 * NFR10.2: serialises the email step of one recipient and date, so two overlapping runs count
 * what the other queued (the lock ends with the transaction).
 */
export async function lockRecipientEmails(
  trx: OrgTransaction,
  recipientId: string,
  runDate: string,
) {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`reminder-emails/${recipientId}/${runDate}`}, 0))`.execute(
    trx,
  );
}

/** BR2.2: an active person of this organisation who has not switched reminder email off. */
export async function wantsReminderEmail(trx: OrgTransaction, recipientId: string) {
  const row = await trx
    .selectFrom('user as u')
    .leftJoin('notification_preferences as p', (j) =>
      j.onRef('p.user_id', '=', 'u.id').on('p.kind', '=', 'item-stale'),
    )
    .select('u.id')
    .where('u.id', '=', recipientId)
    .where('u.organisation_id', '=', currentOrganisation())
    .where('u.status', '=', 'active')
    .where((eb) => eb.or([eb('p.email', 'is', null), eb('p.email', '=', true)]))
    .executeTakeFirst();
  return row !== undefined;
}

/** BR2.2, BR2.4: an email was queued for the reminder; on the last one, how many more wait. */
export async function markReminderQueued(
  trx: OrgTransaction,
  notificationId: string,
  moreWaiting: number | null,
) {
  await trx
    .updateTable('notifications')
    .set({ email_queued_at: new Date(), more_waiting: moreWaiting })
    .where('notification_id', '=', notificationId)
    .execute();
}

/** NFR10.3: how many reminder emails of the date are already queued for the recipient. */
export async function queuedEmailCount(trx: OrgTransaction, recipientId: string, runDate: string) {
  const row = await trx
    .selectFrom('notifications')
    .select((eb) => eb.fn.countAll<string>().as('n'))
    .where('recipient_id', '=', recipientId)
    .where('kind', '=', 'item-stale')
    .where('run_date', '=', runDate)
    .where('email_queued_at', 'is not', null)
    .executeTakeFirstOrThrow();
  return Number(row.n);
}
