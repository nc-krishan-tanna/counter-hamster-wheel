/**
 * NFR13.1, NFR13.3, NFR6.1: the daily check's metrics on api's registry, with the project's `ce_`
 * prefix (monitoring design). No organisation label, no ids, no titles. A registry that already
 * has them shares them.
 */
import { Counter, Histogram, type Registry } from 'prom-client';

export function createFreshnessMetrics(registry: Registry) {
  const duration =
    (registry.getSingleMetric('ce_freshness_check_duration_seconds') as Histogram | undefined) ??
    new Histogram({
      name: 'ce_freshness_check_duration_seconds',
      help: 'Duration of one daily-check run for one organisation',
      buckets: [0.1, 0.5, 1, 5, 10, 20, 30, 40, 50, 60],
      registers: [registry],
    });
  const reminders =
    (registry.getSingleMetric('ce_freshness_reminders_total') as Counter<'result'> | undefined) ??
    new Counter({
      name: 'ce_freshness_reminders_total',
      help: 'Stale items handled by the daily check, by result (reminded, no-recipient, failed)',
      labelNames: ['result'] as const,
      registers: [registry],
    });
  const capped =
    (registry.getSingleMetric('ce_notification_emails_capped_total') as Counter | undefined) ??
    new Counter({
      name: 'ce_notification_emails_capped_total',
      help: 'Reminder emails held back by the 10-a-day cap (still in the inbox)',
      registers: [registry],
    });
  return { duration, reminders, capped };
}

export type FreshnessMetrics = ReturnType<typeof createFreshnessMetrics>;
