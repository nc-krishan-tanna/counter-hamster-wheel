/**
 * The `freshness.daily-check` job (W1; BR1.1 to BR1.5; NFR4.2, NFR10.1 to NFR10.7, NFR13.1,
 * NFR13.4). For one organisation and UTC run date: read the stale items once (a failure here fails
 * the job, which retries), then remind item by item, each in its own transaction, earliest due
 * first; queue the capped reminder emails; upsert the run row; and, when the 50-second bound cut
 * the run short, enqueue the next follow-up (at most three a date). Logs carry ids, counts and
 * error codes only.
 */
import type { Db } from '../db/pool.ts';
import { withOrganisation, type OrgTransaction } from '../db/with-organisation.ts';
import type { Notify } from '../deps.ts';
import { approverIds } from '../identity/index.ts';
import type { Job, JobQueue } from '../jobs/job-queue.ts';
import {
  freshnessOf,
  KnowledgeGraphReader,
  refreshKnowledgeGraphGauges,
} from '../knowledge-graph/index.ts';
import { queueReminderEmails } from './emails.ts';
import type { FreshnessMetrics } from './metrics.ts';
import {
  insertReminderLog,
  latestReminderRunDate,
  setRunDate,
  upsertRun,
  type Attempt,
} from './repo.ts';

export const DAILY_CHECK = 'freshness.daily-check';
const DAY_MS = 86_400_000;
const BUDGET_MS = 50_000;
const MAX_FOLLOW_UPS = 3;
const REMIND_EVERY_DAYS = 7;

export interface DailyCheckDeps {
  db: Db;
  queue: Pick<JobQueue, 'enqueue'>;
  notify: Notify;
  /** U16 BR6.2: chat is switched on for this install (the chatbot's token is set). */
  chat?: boolean;
  metrics: FreshnessMetrics;
  log: (line: Record<string, unknown>) => void;
  /** The clock: the run time, the run-date check and the deadline (injected in tests). */
  now?: () => Date;
  budgetMs?: number;
}

export const dateOf = (d: Date) => d.toISOString().slice(0, 10);
const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);

const refuse = (message: string) =>
  Object.assign(new Error(message), { code: 'invalid-payload', retryable: false });

/** NFR10.7: `{ runDate }` only, today or yesterday in UTC. */
function checkPayload(payload: object, now: Date): string {
  const { runDate } = payload as { runDate?: unknown };
  if (Object.keys(payload).join() !== 'runDate' || typeof runDate !== 'string')
    throw refuse('freshness.daily-check needs { runDate }');
  const today = dateOf(now);
  if (runDate !== today && runDate !== dateOf(new Date(now.getTime() - DAY_MS)))
    throw refuse('freshness.daily-check runs for today or yesterday only');
  return runDate;
}

/** `freshness:<date>` is the first attempt; `freshness:<date>:cont:<n>` follow-up n. */
function attemptOf(key: string | undefined): { attempt: Attempt; n: number } {
  const n = Number(/:cont:([1-3])$/.exec(key ?? '')?.[1] ?? 0);
  return { attempt: n === 0 ? 'first' : (`cont-${n}` as Attempt), n };
}

/** BR1.4: agent owners plus the owners as active people, or the Approvers when no one owns it. */
async function recipientsOf(trx: OrgTransaction, itemId: string) {
  const owners = (await KnowledgeGraphReader.currentOwners(trx, [itemId])).get(itemId) ?? [];
  const people = await KnowledgeGraphReader.expandToPeople(trx, owners);
  const agentIds = owners.filter((o) => o.kind === 'agent').map((o) => o.ref_id);
  const agents = agentIds.length
    ? (
        await trx
          .selectFrom('service_accounts')
          .select('service_account_id')
          .where('service_account_id', 'in', agentIds)
          .where('status', '=', 'active')
          .execute()
      ).map((a) => a.service_account_id)
    : [];
  const humans = people.length > 0 ? people : await approverIds(trx);
  return [...new Set([...humans, ...agents])];
}

export type ItemResult = 'reminded' | 'skipped' | 'no-recipient';

/**
 * BR1.1 to BR1.5, in the item's own transaction: re-check it is active and stale at the run
 * time, that no reminder of its current review is less than 7 days old, then write the reminder
 * row and one `item-stale` notice per recipient.
 */
export async function remindItem(
  deps: Pick<DailyCheckDeps, 'notify'>,
  trx: OrgTransaction,
  r: { itemId: string; runDate: string; runTime: Date },
): Promise<{ result: ItemResult; notifications: number }> {
  const skipped = { result: 'skipped' as const, notifications: 0 };
  const [item] = await KnowledgeGraphReader.getItems(trx, [r.itemId]);
  // Current items carry `lastReviewedAt` (getItems without options); the guard narrows the type.
  if (!item || item.status !== 'active' || !('lastReviewedAt' in item)) return skipped;
  if (freshnessOf(item.lastReviewedAt, item.reviewPeriodDays, r.runTime) !== 'stale')
    return skipped;
  const latest = await latestReminderRunDate(trx, r.itemId);
  if (latest && daysBetween(latest, r.runDate) < REMIND_EVERY_DAYS) return skipped;
  const recipients = await recipientsOf(trx, r.itemId);
  if (recipients.length === 0) return { result: 'no-recipient', notifications: 0 };
  const fresh = await insertReminderLog(trx, {
    itemId: r.itemId,
    runDate: r.runDate,
    recipientCount: recipients.length,
  });
  if (!fresh) return skipped;
  let notifications = 0;
  for (const recipientId of recipients) {
    const id = await deps.notify.notify(trx, recipientId, 'item-stale', `item:${r.itemId}`);
    if (!id) continue;
    await setRunDate(trx, id, r.runDate);
    notifications += 1;
  }
  return { result: 'reminded', notifications };
}

export function createDailyCheck(deps: DailyCheckDeps) {
  const now = deps.now ?? (() => new Date());
  const budget = deps.budgetMs ?? BUDGET_MS;

  return async (job: Pick<Job, 'organisationId' | 'payload' | 'idempotencyKey'>) => {
    const started = performance.now();
    const runTime = now();
    const runDate = checkPayload(job.payload, runTime);
    const { attempt, n } = attemptOf(job.idempotencyKey);
    const organisationId = job.organisationId;

    // NFR10.6: outside the per-item guard, so an unreadable list fails (and retries) the job.
    const stale = await withOrganisation(deps.db, organisationId, (trx) =>
      KnowledgeGraphReader.staleItems(trx, runTime),
    );
    const due = (i: (typeof stale)[number]) =>
      new Date(i.lastReviewedAt).getTime() + i.reviewPeriodDays * DAY_MS;
    stale.sort((a, b) => due(a) - due(b) || a.itemId.localeCompare(b.itemId));

    const counts = { reminded: 0, notifications: 0, noRecipient: 0, failed: 0 };
    let truncated = false;
    for (const item of stale) {
      if (now().getTime() - runTime.getTime() > budget) {
        truncated = true;
        break;
      }
      try {
        const done = await withOrganisation(deps.db, organisationId, (trx) =>
          remindItem(deps, trx, { itemId: item.itemId, runDate, runTime }),
        );
        counts.notifications += done.notifications;
        if (done.result === 'reminded') counts.reminded += 1;
        if (done.result === 'no-recipient') {
          counts.noRecipient += 1;
          deps.log({ msg: 'stale item has no one to remind', organisationId, itemId: item.itemId });
        }
        if (done.result !== 'skipped') deps.metrics.reminders.inc({ result: done.result });
      } catch (error) {
        counts.failed += 1;
        deps.metrics.reminders.inc({ result: 'failed' });
        deps.log({
          msg: 'stale item reminder failed',
          organisationId,
          itemId: item.itemId,
          errCode: (error as { code?: string }).code ?? 'unknown',
        });
      }
    }

    const emails = await queueReminderEmails(deps, organisationId, runDate);
    if (emails.held > 0) deps.metrics.capped.inc(emails.held);

    await withOrganisation(deps.db, organisationId, async (trx) => {
      await upsertRun(trx, { runDate, attempt, complete: !truncated });
      if (truncated && n < MAX_FOLLOW_UPS)
        await deps.queue.enqueue(
          trx,
          DAILY_CHECK,
          { runDate },
          {
            idempotencyKey: `freshness:${runDate}:cont:${n + 1}`,
          },
        );
    });
    await refreshKnowledgeGraphGauges(deps.db, [organisationId], runTime);

    deps.metrics.duration.observe((performance.now() - started) / 1000);
    deps.log({
      msg: 'freshness daily check',
      organisationId,
      runDate,
      attempt,
      checked: stale.length,
      ...counts,
      emails: emails.queued,
      truncated,
    });
  };
}
