/**
 * NFR13.1, NFR6.1: U17's three metrics on api's metrics endpoint. Labels carry the scenario status
 * only, never an organisation or any content. A registry that already has them shares them.
 */
import { Counter, Histogram, type Registry } from 'prom-client';

export function createSimulationMetrics(registry: Registry) {
  const created =
    (registry.getSingleMetric('ce_sandbox_created_total') as Counter | undefined) ??
    new Counter({
      name: 'ce_sandbox_created_total',
      help: 'Sandboxes made',
      registers: [registry],
    });
  const duration =
    (registry.getSingleMetric('ce_scenario_duration_seconds') as Histogram<'status'> | undefined) ??
    new Histogram({
      name: 'ce_scenario_duration_seconds',
      help: 'Scenario run duration by status',
      labelNames: ['status'] as const,
      buckets: [0.1, 0.25, 0.5, 1, 2.5, 5, 10, 20, 30],
      registers: [registry],
    });
  const dropped =
    (registry.getSingleMetric('ce_scenario_citations_dropped_total') as Counter | undefined) ??
    new Counter({
      name: 'ce_scenario_citations_dropped_total',
      help: 'Citations dropped because they named an item that was not sent to the model',
      registers: [registry],
    });
  return { created, duration, dropped };
}

export type SimulationMetrics = ReturnType<typeof createSimulationMetrics>;
