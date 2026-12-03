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
  type SubjectType,
} from './repo.ts';

const SUBJECT =
  /^(item|support-session):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A caller's programming error (unknown kind, malformed subject): its transaction fails. */
const invalid = (what: string) =>
  Object.assign(new Error(`invalid notification ${what}`), { code: 'invalid-notification' });

async function subjectExists(trx: OrgTransaction, type: SubjectType, id: string) {
  const row =
    type === 'item'
      ? await trx
          .selectFrom('items')
          .select('item_id')
          .where('item_id', '=', id)
          .where('status', '=', 'active')
          .executeTakeFirst()
      : await trx
          .selectFrom('support_sessions')
          .select('support_session_id')
          .where('support_session_id', '=', id)
          .executeTakeFirst();
  return row !== undefined;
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

export function createNotify(deps: { queue: Pick<JobQueue, 'enqueue'> }): Notify {
  return {
    async notify(trx, recipientId, kindIn, subjectRef) {
      const kind = kindIn as NotificationKind;
      if (!NOTIFICATION_KINDS.includes(kind)) throw invalid('kind');
      const [, type, rawId] = SUBJECT.exec(subjectRef) ?? [];
      if (!type || !rawId) throw invalid('subject');
      const subjectType = type as SubjectType;
      const subjectId = rawId.toLowerCase();
      if (!(await subjectExists(trx, subjectType, subjectId))) throw notFound();
      const recipient = await recipientKind(trx, recipientId);
      if (!recipient) throw notFound();

      const id = await insertNotification(trx, { recipientId, kind, subjectType, subjectId });
      if (!id || kind === 'item-stale' || recipient !== 'user') return id;
      const email = (await getPreferences(trx, recipientId)).find((p) => p.kind === kind)?.email;
      if (email === false) return id;
      await deps.queue.enqueue(trx, 'email.send', { kind: 'notification', subjectId: id });
      await markEmailQueued(trx, id);
      return id;
    },
  };
}
