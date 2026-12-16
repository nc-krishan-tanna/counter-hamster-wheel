/**
 * Notification and NotificationPreference data access (entities.md; BR2.1, BR2.5, BR2.6). Every
 * statement runs in the caller's `withOrganisation` transaction, under row-level security.
 */
import { sql } from 'kysely';
import type { NotificationKind } from '@ce/db/schema';
import type { OrgTransaction } from '../db/with-organisation.ts';
import { currentOrganisation } from '../repo/current-organisation.ts';
import { decodeKeyset, dropAt, encodeKeyset, pageOf } from '../repo/page.ts';

export const NOTIFICATION_KINDS: readonly NotificationKind[] = [
  'item-stale',
  'item.unowned',
  'support-session-opened',
  // U8 (functional spec, U7 Notify changes).
  'connection-failed',
  'connection-recovered',
  'upload-unreadable',
  // U9 BR2.3.
  'extraction-waiting',
];
export type SubjectType = 'item' | 'support-session' | 'connection' | 'source-document';

const PAGE = { default: 50, max: 200 } as const;

/** BR2.1, Q2: the new id, or undefined when the same notice was already written today (UTC). */
export async function insertNotification(
  trx: OrgTransaction,
  n: { recipientId: string; kind: NotificationKind; subjectType: SubjectType; subjectId: string },
): Promise<string | undefined> {
  const row = await trx
    .insertInto('notifications')
    .values({
      organisation_id: currentOrganisation(),
      recipient_id: n.recipientId,
      kind: n.kind,
      subject_type: n.subjectType,
      subject_id: n.subjectId,
    })
    .onConflict((oc) => oc.doNothing())
    .returning('notification_id')
    .executeTakeFirst();
  return row?.notification_id;
}

export interface InboxRow {
  notificationId: string;
  kind: NotificationKind;
  subjectType: SubjectType;
  subjectId: string;
  createdAt: Date;
  read: boolean;
}

/** BR2.5, NFR4.5: the recipient's notifications, newest first, keyset-paged. */
export async function listInbox(
  trx: OrgTransaction,
  recipientId: string,
  o: { limit?: number; cursor?: string },
): Promise<{ notifications: InboxRow[]; nextCursor: string | null }> {
  const limit = Math.min(Math.max(o.limit ?? PAGE.default, 1), PAGE.max);
  const after = decodeKeyset(o.cursor);
  const rows = await trx
    .selectFrom('notifications')
    .select([
      'notification_id as notificationId',
      'kind',
      'subject_type as subjectType',
      'subject_id as subjectId',
      'created_at as createdAt',
      sql<boolean>`read_at IS NOT NULL`.as('read'),
      sql<string>`created_at::text`.as('at'),
    ])
    .where('recipient_id', '=', recipientId)
    .$if(after !== undefined, (q) =>
      q.where(
        sql<boolean>`(created_at, notification_id) < (${after?.at}::timestamptz, ${after?.id}::uuid)`,
      ),
    )
    .orderBy('created_at', 'desc')
    .orderBy('notification_id', 'desc')
    .limit(limit + 1)
    .execute();
  const page = pageOf(rows, limit, (last) => encodeKeyset(last.at, last.notificationId));
  return { notifications: page.items.map(dropAt), nextCursor: page.nextCursor };
}

/** BR2.5: sets `read_at` once; false when the notification is not the recipient's. */
export async function markRead(trx: OrgTransaction, recipientId: string, notificationId: string) {
  const row = await trx
    .updateTable('notifications')
    .set({ read_at: sql`coalesce(read_at, now())` })
    .where('notification_id', '=', notificationId)
    .where('recipient_id', '=', recipientId)
    .returning('notification_id')
    .executeTakeFirst();
  return row !== undefined;
}

/** BR2.6: every kind with its email switch; no row means on. */
export async function getPreferences(trx: OrgTransaction, userId: string) {
  const rows = await trx
    .selectFrom('notification_preferences')
    .select(['kind', 'email'])
    .where('user_id', '=', userId)
    .execute();
  const off = new Map(rows.map((r) => [r.kind, r.email]));
  return NOTIFICATION_KINDS.map((kind) => ({ kind, email: off.get(kind) ?? true }));
}

/** BR2.6: one upsert per kind sent; kinds not sent keep what they had. */
export async function setPreferences(
  trx: OrgTransaction,
  userId: string,
  preferences: { kind: NotificationKind; email: boolean }[],
) {
  for (const p of preferences)
    await trx
      .insertInto('notification_preferences')
      .values({
        organisation_id: currentOrganisation(),
        user_id: userId,
        kind: p.kind,
        email: p.email,
        updated_at: new Date(),
      })
      .onConflict((oc) =>
        oc
          .columns(['organisation_id', 'user_id', 'kind'])
          .doUpdateSet({ email: p.email, updated_at: new Date() }),
      )
      .execute();
}

/** The stored notification, for the email lookup (W2 step 4). */
export async function getNotification(trx: OrgTransaction, notificationId: string) {
  return trx
    .selectFrom('notifications')
    .select([
      'notification_id as notificationId',
      'recipient_id as recipientId',
      'kind',
      'subject_type as subjectType',
      'subject_id as subjectId',
      'more_waiting as moreWaiting',
    ])
    .where('notification_id', '=', notificationId)
    .executeTakeFirst();
}

/** BR2.2: records that an email was queued, and how many more wait in the inbox (BR2.4). */
export async function markEmailQueued(
  trx: OrgTransaction,
  notificationId: string,
  moreWaiting: number | null = null,
) {
  await trx
    .updateTable('notifications')
    .set({ email_queued_at: new Date(), more_waiting: moreWaiting })
    .where('notification_id', '=', notificationId)
    .execute();
}
