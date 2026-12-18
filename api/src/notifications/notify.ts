/**
 * C7 `Notify` (W2; BR2.1, BR2.2; NFR5.5; NFR design Q1, Q2). Runs in the caller's organisation
 * transaction, so row-level security limits every read: the kind must be known, the subject an
 * active item or a support session of this organisation, the recipient an active person or
 * service account of it. A same-day repeat writes nothing. For every kind but `item-stale`
 * (queued by the daily check with the cap), an active person who has not switched email off gets
 * `email.send { kind: 'notification', subjectId }` in the same transaction.
 */
import type { NotificationKind } from '@ce/db/schema';
import type { Notify } from '../deps.ts';
import type { OrgTransaction } from '../db/with-organisation.ts';
import { notFound } from '../domain/errors.ts';
import type { JobQueue } from '../jobs/job-queue.ts';
import { currentOrganisation } from '../repo/current-organisation.ts';
import {
  NOTIFICATION_KINDS,
  getPreferences,
  insertNotification,
  markEmailQueued,
  wantsChat,
  type SubjectType,
} from './repo.ts';

/** RD2: one job per notification, so two copies never send it at once. */
export const enqueueDelivery = (
  queue: Pick<JobQueue, 'enqueue'>,
  trx: OrgTransaction,
  id: string,
) =>
  queue.enqueue(
    trx,
    'notification.deliver',
    { notificationId: id },
    { idempotencyKey: `chat:${id}` },
  );

const SUBJECT =
  /^(item|support-session|connection|source-document|chat-workspace):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/** U8: which subject type each kind points at; a mismatch is the caller's error. */
const SUBJECT_OF: Partial<Record<NotificationKind, SubjectType>> = {
  'connection-failed': 'connection',
  'connection-recovered': 'connection',
  'upload-unreadable': 'source-document',
  // U9 BR2.3: points at the document that has waited longest.
  'extraction-waiting': 'source-document',
  // U16 BR5.3: points at the chat workspace link whose keys were refused.
  'chat-app-failing': 'chat-workspace',
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A caller's programming error (unknown kind, malformed subject): its transaction fails. */
const invalid = (what: string) =>
  Object.assign(new Error(`invalid notification ${what}`), { code: 'invalid-notification' });

async function subjectExists(trx: OrgTransaction, type: SubjectType, id: string) {
  switch (type) {
    case 'item':
      return (
        (await trx
          .selectFrom('items')
          .select('item_id')
          .where('item_id', '=', id)
          .where('status', '=', 'active')
          .executeTakeFirst()) !== undefined
      );
    case 'support-session':
      return (
        (await trx
          .selectFrom('support_sessions')
          .select('support_session_id')
          .where('support_session_id', '=', id)
          .executeTakeFirst()) !== undefined
      );
    // U8: a connection or source document of this organisation (row-level security).
    case 'connection':
      return (
        (await trx
          .selectFrom('connections')
          .select('connection_id')
          .where('connection_id', '=', id)
          .where('state', '<>', 'removed')
          .executeTakeFirst()) !== undefined
      );
    case 'source-document':
      return (
        (await trx
          .selectFrom('source_documents')
          .select('source_document_id')
          .where('source_document_id', '=', id)
          .executeTakeFirst()) !== undefined
      );
    case 'chat-workspace':
      return (
        (await trx
          .selectFrom('chat_workspace_links')
          .select('chat_workspace_link_id')
          .where('chat_workspace_link_id', '=', id)
          .executeTakeFirst()) !== undefined
      );
  }
}

/** 'user' for an active person, 'agent' for an active service account, else undefined. */
async function recipientKind(trx: OrgTransaction, recipientId: string) {
  const person = await trx
    .selectFrom('user')
    .select('id')
    .where('id', '=', recipientId)
    .where('organisation_id', '=', currentOrganisation())
    .where('status', '=', 'active')
    .executeTakeFirst();
  if (person) return 'user' as const;
  if (!UUID.test(recipientId)) return undefined;
  const agent = await trx
    .selectFrom('service_accounts')
    .select('service_account_id')
    .where('service_account_id', '=', recipientId)
    .where('status', '=', 'active')
    .executeTakeFirst();
  return agent ? ('agent' as const) : undefined;
}

/**
 * U16 BR6.2: `chat` is true only when chat is switched on for this install (the chatbot's token
 * is set); then a person who chose chat for the kind and has a direct-message reference also
 * gets `notification.deliver`, whatever they chose for email.
 */
export function createNotify(deps: { queue: Pick<JobQueue, 'enqueue'>; chat?: boolean }): Notify {
  return {
    async notify(trx, recipientId, kindIn, subjectRef) {
      const kind = kindIn as NotificationKind;
      if (!NOTIFICATION_KINDS.includes(kind)) throw invalid('kind');
      const [, type, rawId] = SUBJECT.exec(subjectRef) ?? [];
      if (!type || !rawId) throw invalid('subject');
      const subjectType = type as SubjectType;
      const expected = SUBJECT_OF[kind];
      if (expected ? subjectType !== expected : !['item', 'support-session'].includes(subjectType))
        throw invalid('subject');
      const subjectId = rawId.toLowerCase();
      if (!(await subjectExists(trx, subjectType, subjectId))) throw notFound();
      const recipient = await recipientKind(trx, recipientId);
      if (!recipient) throw notFound();

      const id = await insertNotification(trx, { recipientId, kind, subjectType, subjectId });
      if (!id || kind === 'item-stale' || recipient !== 'user') return id;
      const email = (await getPreferences(trx, recipientId)).find((p) => p.kind === kind)?.email;
      if (email !== false) {
        await deps.queue.enqueue(trx, 'email.send', { kind: 'notification', subjectId: id });
        await markEmailQueued(trx, id);
      }
      if (deps.chat && (await wantsChat(trx, recipientId, kind)))
        await enqueueDelivery(deps.queue, trx, id);
      return id;
    },
  };
}
