/**
 * NFR13.1, NFR6.1: U5's two metrics on api's metrics endpoint. Labels carry the subject and status
 * only, never an organisation or any content. A registry that already has them shares them.
 */
import { Counter, Histogram, type Registry } from 'prom-client';

export function createAssessmentMetrics(registry: Registry) {
  const duration =
    (registry.getSingleMetric('assessment_duration_seconds') as
      Histogram<'subject' | 'status'> | undefined) ??
    new Histogram({
      name: 'assessment_duration_seconds',
      help: 'Impact assessment duration by subject and status',
      labelNames: ['subject', 'status'] as const,
      buckets: [0.1, 0.25, 0.5, 1, 2.5, 5, 10, 20, 40],
      registers: [registry],
    });
  const dropped =
    (registry.getSingleMetric('assessment_contradictions_dropped_total') as Counter | undefined) ??
    new Counter({
      name: 'assessment_contradictions_dropped_total',
      help: 'Contradictions dropped because they named an item that was not sent to the model',
      registers: [registry],
    });
  return { duration, dropped };
}

export type AssessmentMetrics = ReturnType<typeof createAssessmentMetrics>;
