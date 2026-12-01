/**
 * What U2's services receive (identity, tenancy, settings): the api pool, Tenancy's system pool
 * (used only inside tenancy/), Better Auth, the job queue, U7's `Notify`, the install settings and
 * a clock. Routes never see this object; they get the bound operations only.
 */
import type { Auth } from '@ce/db/auth';
import type { Db } from './db/pool.ts';
import type { OrgTransaction } from './db/with-organisation.ts';
import type { JobQueue } from './jobs/job-queue.ts';

/** C7 `Notify` (owned by U7): writes the notice in the caller's transaction. */
export interface Notify {
  notify(trx: OrgTransaction, recipientId: string, kind: string, subjectRef: string): Promise<void>;
}

/**
 * shortcut: no inbox until U7; U7 replaces this adapter. It is still called inside the
 * caller's transaction, once per recipient, so the call sites are final.
 */
export const noInboxYet: Notify = { notify: async () => undefined };

export interface ServiceDeps {
  db: Db;
  sys: Db;
  auth: Auth;
  queue: Pick<JobQueue, 'enqueue'>;
  notify: Notify;
  install: { installMode: 'hosted' | 'self-hosted'; hostingRegion?: string };
  now: () => Date;
}
