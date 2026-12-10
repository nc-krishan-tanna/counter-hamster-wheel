/**
 * The worker's U8 job handlers, grouped by the runner pool each needs (scalability design,
 * NFR4.8 to NFR4.11): each sync, upload and listener slot is its own runner taking one job at a
 * time, so a long sync never waits behind another and one extraction at a time fits the 1 GB
 * limit. `connection.push-setup` is short and joins the worker's existing runner.
 */
import { parseKeyring } from '@ce/db/ai-key-seal';
import { loadRegistry } from '@ce/connectors/registry';
import type { InstallMode } from '@ce/api/ai-gateway/index';
import { createObjectStore, type ObjectStoreConfig } from '@ce/api/ingestion/object-store';
import type { JobHandler } from '@ce/api/jobs/runner';
import { Registry } from 'prom-client';
import { createWorkerIngestionMetrics } from '../metrics.ts';
import { createIngestionApiClient } from './api-client.ts';
import { createExportHandler } from './export-handler.ts';
import { createListenHandler } from './listen-handler.ts';
import { createPushSetupHandler } from './push-setup-handler.ts';
import { createSyncHandler } from './sync-handler.ts';
import { createUploadHandler } from './upload-handler.ts';

export interface WorkerIngestionSettings {
  objectStore: ObjectStoreConfig;
  syncConcurrency: number;
  uploadConcurrency: number;
  listenerSlots: number;
  pageSize: number;
  extractBinary: string;
  /** The api's internal address and the worker's system credential (shared with email). */
  apiUrl: string;
  systemToken: string;
  /** `AI_KEY_ENCRYPTION_KEYS`: the same keyring as `api`, to open sealed credentials. */
  keys: string;
  installMode: InstallMode;
  testConnector: boolean;
}

export interface RunnerPool {
  handlers: Record<string, JobHandler>;
  slots: number;
}

export function workerIngestion(s: WorkerIngestionSettings) {
  const api = createIngestionApiClient({ apiUrl: s.apiUrl, systemToken: s.systemToken });
  const store = createObjectStore(s.objectStore);
  const keyring = parseKeyring(s.keys);
  const connectors = loadRegistry({ testFlag: s.testConnector }).available;
  const common = { api, keyring, connectors, installMode: s.installMode };
  // The worker's `/metrics` registry; `startWorker` adds its queue metrics to it.
  const registry = new Registry();
  const metrics = createWorkerIngestionMetrics(registry);
  const exportHandler = createExportHandler({
    api,
    store,
    testConnector: s.testConnector,
    metrics,
  });
  return {
    registry,
    /** Joins the worker's existing runner. */
    handlers: {
      'connection.push-setup': createPushSetupHandler(common),
    } as Record<string, JobHandler>,
    pools: [
      {
        handlers: {
          'connection.sync': createSyncHandler({
            ...common,
            store,
            limits: { pageSize: s.pageSize },
            metrics,
            extract: { binary: s.extractBinary },
          }),
        },
        slots: s.syncConcurrency,
      },
      {
        handlers: {
          'upload.process': createUploadHandler({
            api,
            store,
            extractBinary: s.extractBinary,
            metrics,
          }),
        },
        slots: s.uploadConcurrency,
      },
      {
        handlers: { 'connection.listen': createListenHandler(common) },
        slots: s.listenerSlots,
      },
      // U13 NFR4.15: one export job at a time, fixed (a second slot would need its own 256 MB).
      {
        handlers: { 'export.scan': exportHandler, 'export.import': exportHandler },
        slots: 1,
      },
    ] as RunnerPool[],
  };
}
