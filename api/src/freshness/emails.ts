/**
 * W1 step 5 (BR2.2, BR2.4; NFR10.1, NFR10.3): queue the run date's reminder emails, at most 10
 * per recipient per date, oldest due first, one transaction per recipient that enqueues the jobs
 * and marks the notifications together. When some stay unqueued, the last one queued carries how
 * many more wait in the inbox. Once 10 are queued, a follow-up queues nothing and leaves that alone.
 */
import type { Db } from '../db/pool.ts';
import { withOrganisation } from '../db/with-organisation.ts';
import type { JobQueue } from '../jobs/job-queue.ts';
import { enqueueDelivery, wantsChat } from '../notifications/index.ts';
import {
  lockRecipientEmails,
  markReminderQueued,
  queuedEmailCount,
  recipientsWithUnemailed,
  unemailedReminders,
  wantsReminderEmail,
} from './repo.ts';

export const EMAIL_CAP = 10;

export async function queueReminderEmails(
  // U16 BR6.2: `chat` is on when chat is switched on for the install.
  deps: { db: Db; queue: Pick<JobQueue, 'enqueue'>; chat?: boolean },
  organisationId: string,
  runDate: string,
): Promise<{ queued: number; held: number }> {
  const recipients = await withOrganisation(deps.db, organisationId, (trx) =>
    recipientsWithUnemailed(trx, runDate),
  );
  let queued = 0;
  let held = 0;
  for (const recipientId of recipients) {
    const done = await withOrganisation(deps.db, organisationId, async (trx) => {
      if (!(await wantsReminderEmail(trx, recipientId))) return { queued: 0, held: 0 };
      await lockRecipientEmails(trx, recipientId, runDate);
      const room = EMAIL_CAP - (await queuedEmailCount(trx, recipientId, runDate));
      if (room <= 0) return { queued: 0, held: 0 };
      const waiting = await unemailedReminders(trx, recipientId, runDate);
      const now = waiting.slice(0, room);
      const rest = waiting.length - now.length;
      // shortcut: a stale chat reminder rides with the email reminder (same cap); a person with
      // email off gets none by chat either. Upgrade when chat-only reminders are asked for.
      const chat = deps.chat === true && (await wantsChat(trx, recipientId, 'item-stale'));
      for (const [i, id] of now.entries()) {
        await deps.queue.enqueue(trx, 'email.send', { kind: 'notification', subjectId: id });
        if (chat) await enqueueDelivery(deps.queue, trx, id);
        await markReminderQueued(trx, id, i === now.length - 1 && rest > 0 ? rest : null);
      }
      return { queued: now.length, held: rest };
    });
    queued += done.queued;
    held += done.held;
  }
  return { queued, held };
}
