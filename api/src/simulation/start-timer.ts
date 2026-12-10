/**
 * BR2.5 (security design, Expiry sweep): every 10 minutes, delete the expired sandboxes of each
 * active organisation (Tenancy, system role), one organisation transaction each, so the sweep never
 * crosses organisations. Not a job-queue job: the queue's scheduler is off. Two `api` copies may
 * both run it; the delete is one idempotent statement, so no lock is needed. A late or missed
 * sweep never shows an expired sandbox, because every read checks `expires_at` itself (NFR5.2).
 */
import { withOrganisation, type OrgTransaction } from '../db/with-organisation.ts';
import type { ServiceDeps } from '../deps.ts';
import { activeOrganisations } from '../tenancy/index.ts';
import { deleteExpiredSandboxes } from './repo.ts';

const TEN_MINUTES = 600_000;

export function startSimulationTimer(deps: {
  services: ServiceDeps;
  now?: () => Date;
  intervalMs?: number;
  /** Tick once at start (the catch-up); tests that drive `tick` themselves turn it off. */
  runAtStart?: boolean;
  /** The delete, replaceable by tests that need one organisation to fail. */
  deleteExpired?: (trx: OrgTransaction, now: Date) => Promise<number>;
  log?: (line: Record<string, unknown>) => void;
}) {
  const now = deps.now ?? (() => new Date());
  const deleteExpired = deps.deleteExpired ?? deleteExpiredSandboxes;
  const { db } = deps.services;

  /** The number of sandboxes deleted in this tick, across organisations. */
  async function tick(): Promise<number> {
    const at = now();
    let deleted = 0;
    for (const organisationId of await activeOrganisations(deps.services)) {
      try {
        deleted += await withOrganisation(db, organisationId, (trx) => deleteExpired(trx, at));
      } catch (error) {
        // One organisation's failure never stops the others; the next tick tries again.
        deps.log?.({
          msg: 'sandbox expiry failed',
          organisationId,
          errCode: (error as { code?: string }).code ?? 'unknown',
        });
      }
    }
    return deleted;
  }

  const safeTick = () =>
    void tick().catch((error: unknown) =>
      deps.log?.({ msg: 'sandbox expiry failed', errCode: (error as { code?: string }).code }),
    );
  if (deps.runAtStart !== false) safeTick();
  const timer = setInterval(safeTick, deps.intervalMs ?? TEN_MINUTES);
  timer.unref();
  return { tick, stop: () => clearInterval(timer) };
}
