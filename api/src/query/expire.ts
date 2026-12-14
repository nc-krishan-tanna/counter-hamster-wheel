/**
 * WF6 the daily `conversation.expire` job (BR6.1; NFR6.2, NFR13.5; scalability design): one
 * organisation's conversations past their retention, 200 per short transaction, each batch's
 * unsubmitted drafts discarded through U6 before the conversations and their messages are deleted.
 * The organisation is the job's, never the payload's. A rerun deletes nothing more.
 */
import { Registry } from 'prom-client';
import type { Db } from '../db/pool.ts';
import { withOrganisation } from '../db/with-organisation.ts';
import type { Job } from '../jobs/job-queue.ts';
import { discardDraftsInTransaction } from '../proposals/index.ts';
import { createQueryMetrics } from './metrics.ts';
import { deleteConversations, expiredConversations } from './repo.ts';
import { QUERY_LIMITS } from './types.ts';

export const CONVERSATION_EXPIRE = 'conversation.expire';

export function createConversationExpiry(deps: {
  db: Db;
  registry?: Registry;
  now?: () => Date;
  log?: (line: Record<string, unknown>) => void;
}) {
  const metrics = createQueryMetrics(deps.registry ?? new Registry());
  return async (job: Pick<Job, 'organisationId' | 'payload'>) => {
    const started = performance.now();
    const now = (deps.now ?? (() => new Date()))();
    const totals = { deleted: 0, draftsDiscarded: 0 };
    for (;;) {
      const batch = await withOrganisation(deps.db, job.organisationId, async (trx) => {
        const expired = await expiredConversations(trx, now, QUERY_LIMITS.expiryBatch);
        const drafts = await discardDraftsInTransaction(
          trx,
          expired.flatMap((c) => c.draftIds),
        );
        const deleted = await deleteConversations(
          trx,
          expired.map((c) => c.conversationId),
        );
        return { deleted, drafts, size: expired.length };
      });
      totals.deleted += batch.deleted;
      totals.draftsDiscarded += batch.drafts;
      if (batch.deleted > 0) metrics.expired.inc(batch.deleted);
      if (batch.size < QUERY_LIMITS.expiryBatch) break;
    }
    deps.log?.({
      msg: 'conversations expired',
      organisationId: job.organisationId,
      ...totals,
      ms: Math.round(performance.now() - started),
    });
    return totals;
  };
}
