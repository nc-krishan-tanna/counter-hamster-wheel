/**
 * U3's metrics (observability design, NFR13.1 to NFR13.3) on the api's prom-client registry. The
 * app binds its registry's metrics at start; until then (and in tests below the app) the calls do
 * nothing. Labels hold organisation ids only, never content.
 */
import type { ApiMetrics } from '../metrics.ts';

let bound: ApiMetrics | undefined;

export function bindKnowledgeGraphMetrics(metrics: ApiMetrics) {
  bound = metrics;
}

/** Observes the seconds since `started` (a `performance.now()` reading) on a U3 histogram. */
export function observe(
  name: 'kgApply' | 'kgSearch' | 'kgItemRead' | 'kgGraphPage',
  started: number,
) {
  bound?.[name].observe((performance.now() - started) / 1000);
}

export function count(name: 'kgOutOfDate' | 'kgArchived' | 'kgOwnerRemoved') {
  bound?.[name].inc();
}

export function gauge(name: 'kgUnowned' | 'kgStale', organisationId: string, value: number) {
  bound?.[name].set({ organisation_id: organisationId }, value);
}
