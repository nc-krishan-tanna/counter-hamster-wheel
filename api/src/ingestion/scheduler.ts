/**
 * The ingestion scheduler (W5; BR3.1, BR3.2, BR6.4; NFR4.8; security design step 7): a 60-second
 * timer in every `api` copy. Each tick, for every active organisation, it asks for a sync of each
 * due connection and for push setup where push is missing or about to expire (the run guard's
 * single-row updates let only one copy queue each job), deletes expired text, and queues the
 * daily clean-up jobs under a per-date idempotency key. Once an hour it deletes old rate-limit
 * counter rows and sets the stored-bytes and documents gauges. A failure in one organisation never
 * stops the others.
 */
import { deleteOldCounters } from '../access/rate-limits.ts';
import type { Ingestion } from './index.ts';
import * as repo from './repo.ts';

export const TICK_MS = 60_000;
const HOUR_MS = 3_600_000;
export const DAILY_JOBS = ['source.retention', 'source.orphan-cleanup'] as const;
/** U9 (reliability design, Hourly backlog check): stuck runs, the Admin notice, usage purge. */
export const HOURLY_JOBS = ['extraction.backlog-check'] as const;

export function startIngestionScheduler(
  ingestion: Ingestion,
  o: { intervalMs?: number; runAtStart?: boolean } = {},
) {
  const c = ingestion.core;
  let lastCounterCleanup = 0;
  /** U13 BR6.5: no account and a kind taking export files: nothing to sync, ever. */
  const exportOnly = (due: { kindId: string; externalAccountId: string | null }) =>
    due.externalAccountId === null && c.connector(due.kindId)?.manifest.exportImport !== undefined;

  async function expireText(organisationId: string, now: Date) {
    const expired = await c.inOrg(organisationId, (trx) => repo.expiredText(trx, now));
    if (expired.length === 0) return;
    const deleted = await c.store
      .forOrganisation(organisationId)
      .deleteMany(expired.flatMap((v) => (v.textRef ? [v.textRef] : [])));
    c.metrics.objectsDeleted.inc({ job: 'text-expiry' }, deleted);
    await c.inOrg(organisationId, (trx) => repo.clearRefs(trx, expired, { text: true }));
  }

  /** Observability design: object bytes and documents, hourly from the tables (not per scrape). */
  async function measureStorage(organisations: readonly string[]) {
    let bytes = 0;
    let documents = 0;
    for (const organisationId of organisations) {
      const s = await c.inOrg(organisationId, (trx) => repo.storedTotals(trx));
      bytes += s.bytes;
      documents += s.documents;
    }
    c.metrics.objectBytes.set(bytes);
    c.metrics.documents.set(documents);
  }

  async function tickOrganisation(organisationId: string, now: Date) {
    const date = now.toISOString().slice(0, 10);
    await c.inOrg(organisationId, async (trx) => {
      for (const due of await repo.dueConnections(trx, now))
        if (!exportOnly(due))
          await ingestion.sync.requestSyncIn(trx, due.connectionId, 'scheduled');
      for (const id of await repo.pushSetupDue(trx, now, ingestion.push.webhooks))
        await ingestion.push.requestPushSetupIn(trx, id);
      for (const type of DAILY_JOBS)
        await c.queue.enqueue(trx, type, {}, { idempotencyKey: `${type}:${date}` });
      const hour = now.toISOString().slice(0, 13);
      for (const type of HOURLY_JOBS)
        await c.queue.enqueue(trx, type, {}, { idempotencyKey: `${type}:${hour}` });
    });
    await expireText(organisationId, now);
  }

  async function tick() {
    const now = c.now();
    const organisations = await c.organisations();
    for (const organisationId of organisations)
      await tickOrganisation(organisationId, now).catch((error: unknown) =>
        c.log('job.failed', {
          organisationId,
          operation: 'scheduler',
          code: (error as { code?: string })?.code ?? 'scheduler-error',
        }),
      );
    const sinceCleanup = now.getTime() - lastCounterCleanup;
    // A clock set back (or a test's injected clock) counts as due too.
    if (sinceCleanup >= HOUR_MS || sinceCleanup < 0) {
      lastCounterCleanup = now.getTime();
      await deleteOldCounters(c.db, now);
      await measureStorage(organisations);
    }
  }

  let running: Promise<void> | undefined;
  const safeTick = () => {
    // One tick at a time per copy; a slow tick skips the next rather than piling up.
    running ??= tick()
      .catch(() => c.log('job.failed', { operation: 'scheduler', code: 'scheduler-error' }))
      .finally(() => (running = undefined));
    return running;
  };
  const timer = setInterval(() => void safeTick(), o.intervalMs ?? TICK_MS);
  timer.unref();
  if (o.runAtStart ?? true) void safeTick();

  return {
    tick,
    stop() {
      clearInterval(timer);
    },
  };
}
