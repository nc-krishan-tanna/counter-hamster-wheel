/**
 * NFR13.1 to NFR13.5, NFR6.1 (observability design): U14's metrics on api's metrics endpoint.
 * Labels are fixed enums (route, outcome, stage), never an organisation or any content. A registry
 * that already has them shares them.
 */
import { Counter, Histogram, type Registry } from 'prom-client';

const BUCKETS = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 20, 30];

export type QueryRoute = 'search' | 'answer' | 'conversation' | 'life-summary';
export type QueryOutcome = 'answered' | 'no-match' | 'unavailable' | 'rate-limited' | 'error';
export type QueryStage = 'search-terms' | 'search' | 'answer-model' | 'summary-model';

export function createQueryMetrics(registry: Registry) {
  const requests =
    (registry.getSingleMetric('ce_query_requests_total') as
      Counter<'route' | 'outcome'> | undefined) ??
    new Counter({
      name: 'ce_query_requests_total',
      help: 'Knowledge query requests by route and outcome',
      labelNames: ['route', 'outcome'] as const,
      registers: [registry],
    });
  const duration =
    (registry.getSingleMetric('ce_query_duration_seconds') as Histogram<'route'> | undefined) ??
    new Histogram({
      name: 'ce_query_duration_seconds',
      help: 'Knowledge query request duration by route',
      labelNames: ['route'] as const,
      buckets: BUCKETS,
      registers: [registry],
    });
  const stage =
    (registry.getSingleMetric('ce_query_stage_seconds') as Histogram<'stage'> | undefined) ??
    new Histogram({
      name: 'ce_query_stage_seconds',
      help: 'Knowledge query step duration by stage',
      labelNames: ['stage'] as const,
      buckets: BUCKETS,
      registers: [registry],
    });
  const dropped =
    (registry.getSingleMetric('ce_query_citations_dropped_total') as Counter | undefined) ??
    new Counter({
      name: 'ce_query_citations_dropped_total',
      help: 'Answer citations dropped because they named an item that was not sent to the model',
      registers: [registry],
    });
  const expired =
    (registry.getSingleMetric('ce_conversation_expired_total') as Counter | undefined) ??
    new Counter({
      name: 'ce_conversation_expired_total',
      help: 'Ask conversations deleted by the daily expiry',
      registers: [registry],
    });

  /** Times one step. */
  async function timed<T>(name: QueryStage, run: () => Promise<T>): Promise<T> {
    const started = performance.now();
    try {
      return await run();
    } finally {
      stage.observe({ stage: name }, (performance.now() - started) / 1000);
    }
  }

  /** One sample per request, recorded in the route's `finally` (observability design). */
  function request(route: QueryRoute, outcome: QueryOutcome, seconds: number) {
    requests.inc({ route, outcome });
    duration.observe({ route }, seconds);
  }

  return { requests, duration, stage, dropped, expired, timed, request };
}

export type QueryMetrics = ReturnType<typeof createQueryMetrics>;
