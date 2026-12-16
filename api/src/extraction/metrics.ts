/**
 * U9 observability design, Where metrics are recorded: outcome and latency metrics in api, at the
 * moment `batches` and `finish` commit. Labels are fixed enums only: no organisation, no content
 * (NFR6.5). A registry that already has them shares them.
 */
import { Counter, Gauge, Histogram, type Registry } from 'prom-client';

export const END_TO_END_BUCKETS = [15, 30, 60, 90, 120, 180, 240, 300, 600, 1800, 3600];
export const IN_UNIT_BUCKETS = [5, 10, 20, 30, 60, 90, 120, 300];

function counter<L extends string>(registry: Registry, name: string, help: string, labels: L[]) {
  return (
    (registry.getSingleMetric(name) as Counter<L> | undefined) ??
    new Counter({ name, help, labelNames: labels, registers: [registry] })
  );
}
function histogram<L extends string>(
  registry: Registry,
  name: string,
  help: string,
  labels: L[],
  buckets: number[],
) {
  return (
    (registry.getSingleMetric(name) as Histogram<L> | undefined) ??
    new Histogram({ name, help, labelNames: labels, buckets, registers: [registry] })
  );
}
function gauge<L extends string>(registry: Registry, name: string, help: string, labels: L[]) {
  return (
    (registry.getSingleMetric(name) as Gauge<L> | undefined) ??
    new Gauge({ name, help, labelNames: labels, registers: [registry] })
  );
}

export function createExtractionMetrics(registry: Registry) {
  return {
    endToEnd: histogram(
      registry,
      'extraction_end_to_end_seconds',
      'Seconds from the source save to a proposal or sighting, by outcome and split',
      ['outcome', 'queue', 'path', 'trigger'],
      END_TO_END_BUCKETS,
    ),
    inUnit: histogram(
      registry,
      'extraction_in_unit_seconds',
      'Seconds from the first job of a run to a proposal or sighting',
      ['outcome', 'queue', 'path'],
      IN_UNIT_BUCKETS,
    ),
    sloEndToEnd: histogram(
      registry,
      'extraction_slo_end_to_end_seconds',
      'End-to-end seconds for everyday, never-deferred, pushed content (NFR1)',
      [],
      END_TO_END_BUCKETS,
    ),
    sloInUnit: histogram(
      registry,
      'extraction_slo_in_unit_seconds',
      'In-unit seconds for everyday, never-deferred content (NFR1)',
      [],
      IN_UNIT_BUCKETS,
    ),
    started: counter(registry, 'extraction_runs_started_total', 'Runs that started reading', [
      'queue',
    ]),
    deferred: counter(
      registry,
      'extraction_runs_deferred_total',
      'Runs deferred for the first time, by reason',
      ['reason'],
    ),
    statements: counter(
      registry,
      'extraction_statements_total',
      'Statements found, by confidence and outcome',
      ['confidence', 'outcome'],
    ),
    runs: counter(registry, 'extraction_runs_total', 'Runs ended, by end state', ['end']),
    waiting: gauge(registry, 'extraction_waiting_runs', 'Runs waiting, by reason', ['reason']),
    oldestWaiting: gauge(
      registry,
      'extraction_oldest_waiting_seconds',
      'Seconds the oldest waiting run has waited, by reason',
      ['reason'],
    ),
    stuckRecovered: counter(
      registry,
      'extraction_stuck_recovered_total',
      'Runs found stuck reading and sent again by the backlog check',
      [],
    ),
    passagesRead: counter(
      registry,
      'extraction_passages_read_total',
      'Passages reserved for the model',
      [],
    ),
  };
}

export type ExtractionMetrics = ReturnType<typeof createExtractionMetrics>;

/** The observability design's `deferred` reasons: model reasons other than busy count as unavailable. */
export const deferLabel = (reason: string) =>
  reason === 'busy' || reason === 'lease' || reason === 'cap' ? reason : 'unavailable';
