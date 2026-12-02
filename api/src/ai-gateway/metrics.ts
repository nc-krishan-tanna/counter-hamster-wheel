/**
 * NFR13.1, NFR6.1: the two AI metrics on api's metrics endpoint; labels carry task, tier, outcome
 * and reason only, never an organisation or any content. A registry that already has them (a
 * second gateway on the same registry) shares them.
 */
import { Counter, Histogram, type Registry } from 'prom-client';

export function createAiMetrics(registry: Registry) {
  const duration =
    (registry.getSingleMetric('ai_call_duration_seconds') as
      Histogram<'task' | 'tier' | 'outcome'> | undefined) ??
    new Histogram({
      name: 'ai_call_duration_seconds',
      help: 'AI model call duration by task, tier and outcome',
      labelNames: ['task', 'tier', 'outcome'] as const,
      buckets: [0.25, 0.5, 1, 2.5, 5, 10, 20, 30],
      registers: [registry],
    });
  const calls =
    (registry.getSingleMetric('ai_calls_total') as
      Counter<'task' | 'outcome' | 'reason'> | undefined) ??
    new Counter({
      name: 'ai_calls_total',
      help: 'AI model calls by task, outcome and unavailable reason',
      labelNames: ['task', 'outcome', 'reason'] as const,
      registers: [registry],
    });
  return { duration, calls };
}

export type AiMetrics = ReturnType<typeof createAiMetrics>;
