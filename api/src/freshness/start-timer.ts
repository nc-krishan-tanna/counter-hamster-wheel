/**
 * W1 step 1 (NFR10.4; scalability design): every 10 minutes, once past 06:00 UTC, enqueue
 * `freshness.daily-check` for each active organisation (Tenancy, system role) with no run row for
 * today, in that organisation's transaction with key `freshness:<runDate>`. The key makes repeats,
 * from this timer or another api copy, return the existing job; the same tick is the catch-up after
 * downtime. pg-boss cron is off in this project, and a cron job has no organisation (C3).
 */
import { withOrganisation } from '../db/with-organisation.ts';
import type { ServiceDeps } from '../deps.ts';
import { activeOrganisations } from '../tenancy/index.ts';
import { DAILY_CHECK, dateOf } from './daily-check.ts';
import { hasRunOn } from './repo.ts';

const TEN_MINUTES = 600_000;
const START_HOUR_UTC = 6;

export function startFreshnessTimer(deps: {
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
    const at = now();
    if (at.getUTCHours() < START_HOUR_UTC) return [];
    const runDate = dateOf(at);
    const ids: string[] = [];
    for (const organisationId of await activeOrganisations(deps.services)) {
      try {
        const id = await withOrganisation(db, organisationId, async (trx) =>
          (await hasRunOn(trx, runDate))
            ? undefined
            : queue.enqueue(
                trx,
                DAILY_CHECK,
                { runDate },
                {
                  idempotencyKey: `freshness:${runDate}`,
                },
              ),
        );
        if (id) ids.push(id);
      } catch (error) {
        // One organisation's failure never stops the others; the next tick tries again.
        deps.log?.({
          msg: 'freshness start failed',
          organisationId,
          errCode: (error as { code?: string }).code ?? 'unknown',
        });
      }
    }
    return ids;
  }

  const safeTick = () =>
    void tick().catch((error: unknown) =>
      deps.log?.({ msg: 'freshness start failed', errCode: (error as { code?: string }).code }),
    );
  if (deps.runAtStart !== false) safeTick();
  const timer = setInterval(safeTick, deps.intervalMs ?? TEN_MINUTES);
  timer.unref();
  return { tick, stop: () => clearInterval(timer) };
}
