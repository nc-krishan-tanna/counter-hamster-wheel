/**
 * U9 in the worker: the `content.changed` and `content.backfill` handler and its two runner pools
 * (performance design PD1): 2 slots for everyday content, 1 for a first sync's backfill, each
 * taking one job at a time.
 */
import type { Registry } from 'prom-client';
import { createObjectStore, type ObjectStoreConfig } from '@ce/api/ingestion/object-store';
import { createAiGatewayClient } from '../ai-gateway-client.ts';
import type { RunnerPool } from '../ingestion/index.ts';
import { createWorkerExtractionMetrics } from '../metrics.ts';
import { createExtractionApiClient } from './api-client.ts';
import { createExtractionHandler } from './handler.ts';

export const EVERYDAY_SLOTS = 2;
export const BACKFILL_SLOTS = 1;

export interface WorkerExtractionSettings {
  apiUrl: string;
  systemToken: string;
  objectStore: ObjectStoreConfig;
  registry: Registry;
}

export function workerExtraction(s: WorkerExtractionSettings): { pools: RunnerPool[] } {
  const store = createObjectStore(s.objectStore);
  const model = createAiGatewayClient({ apiUrl: s.apiUrl, systemToken: s.systemToken });
  const handler = createExtractionHandler({
    api: createExtractionApiClient({ apiUrl: s.apiUrl, systemToken: s.systemToken }),
    model: {
      complete: (organisationId, input) => model.forOrganisation(organisationId).complete(input),
    },
    store: { get: (organisationId, key) => store.forOrganisation(organisationId).get(key) },
    metrics: createWorkerExtractionMetrics(s.registry),
  });
  return {
    pools: [
      { handlers: { 'content.changed': handler }, slots: EVERYDAY_SLOTS },
      { handlers: { 'content.backfill': handler }, slots: BACKFILL_SLOTS },
    ],
  };
}

export { createExtractionHandler, ExtractionError } from './handler.ts';
