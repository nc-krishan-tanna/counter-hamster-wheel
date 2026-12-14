/**
 * WF6 (reliability design): every 10 minutes, enqueue `conversation.expire` for each active
 * organisation (Tenancy, system role), in that organisation's transaction with the key
 * `conversation.expire:<organisation>:<date>`. The key makes repeats, from this timer or another api
 * copy, return the existing job, so the job runs once a day; the same tick is the catch-up after
 * downtime. pg-boss cron is off in this project, and a cron job has no organisation (C3).
 */
import { withOrganisation } from '../db/with-organisation.ts';
import type { ServiceDeps } from '../deps.ts';
import { activeOrganisations } from '../tenancy/index.ts';
import { CONVERSATION_EXPIRE } from './expire.ts';

const TEN_MINUTES = 600_000;

export function startConversationExpiryTimer(deps: {
  services: ServiceDeps;
  now?: () => Date;
  intervalMs?: number;
  /** Tick once at start (the catch-up); tests that drive `tick` themselves turn it off. */
  runAtStart?: boolean;
  log?: (line: Record<string, unknown>) => void;
}) {
  const now = deps.now ?? (() => new Date());
  const { db, queue } = deps.services;

  /** The job ids enqueued (or found) for this tick's date. */
  async function tick(): Promise<string[]> {
    const date = now().toISOString().slice(0, 10);
    const ids: string[] = [];
    for (const organisationId of await activeOrganisations(deps.services)) {
      try {
        ids.push(
          await withOrganisation(db, organisationId, (trx) =>
            queue.enqueue(
              trx,
              CONVERSATION_EXPIRE,
              { organisationId, date },
              { idempotencyKey: `${CONVERSATION_EXPIRE}:${organisationId}:${date}` },
            ),
          ),
        );
      } catch (error) {
        // One organisation's failure never stops the others; the next tick tries again.
        deps.log?.({
          msg: 'conversation expiry start failed',
          organisationId,
          errCode: (error as { code?: string }).code ?? 'unknown',
        });
      }
    }
    return ids;
  }

  const safeTick = () =>
    void tick().catch((error: unknown) =>
      deps.log?.({
        msg: 'conversation expiry start failed',
        errCode: (error as { code?: string }).code,
      }),
    );
  if (deps.runAtStart !== false) safeTick();
  const timer = setInterval(safeTick, deps.intervalMs ?? TEN_MINUTES);
  timer.unref();
  return { tick, stop: () => clearInterval(timer) };
}
