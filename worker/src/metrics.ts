/**
 * Worker metrics (observability design): queue depth, oldest waiting job and dead letters per
 * job type, read from pg-boss on each scrape, plus attempts counted by the runner.
 */
import type PgBoss from 'pg-boss';
import { Counter, Gauge, Histogram, Registry, collectDefaultMetrics } from 'prom-client';
import { deadLetterQueue } from '@ce/db/queues';

export function createWorkerMetrics(
  boss: PgBoss,
  types: readonly string[],
  registry = new Registry(),
) {
  collectDefaultMetrics({ register: registry });

  new Gauge({
    name: 'job_queue_depth',
    help: 'Jobs waiting to run, by type',
    labelNames: ['type'] as const,
    registers: [registry],
    async collect() {
      for (const type of types) this.set({ type }, await boss.getQueueSize(type));
    },
  });
  new Gauge({
    name: 'job_oldest_waiting_seconds',
    help: 'Age of the oldest job waiting to run, by type',
    labelNames: ['type'] as const,
    registers: [registry],
    async collect() {
      for (const type of types) {
        const { rows } = await boss.getDb().executeSql(
          `SELECT COALESCE(EXTRACT(EPOCH FROM now() - min(created_on)), 0)::float AS age
             FROM pgboss.job WHERE name = $1 AND state IN ('created', 'retry')`,
          [type],
        );
        this.set({ type }, Number(rows[0]?.age ?? 0));
      }
    },
  });
  new Gauge({
    name: 'dead_letter_count',
    help: 'Jobs in the dead-letter queue, by type',
    labelNames: ['type'] as const,
    registers: [registry],
    async collect() {
      for (const type of types) this.set({ type }, await boss.getQueueSize(deadLetterQueue(type)));
    },
  });
  const attempts = new Counter({
    name: 'job_attempts_total',
    help: 'Job attempts by type and result',
    labelNames: ['type', 'result'] as const,
    registers: [registry],
  });

  return { registry, attempts };
}

export type WorkerMetrics = ReturnType<typeof createWorkerMetrics>;

const SECONDS = [0.1, 0.5, 1, 2, 5, 10, 30, 60, 120, 300, 600];

/**
 * U8's worker metrics (observability design): syncs, documents and uploads. Labels: kind ids
 * from the registry, triggers, outcomes, C4 codes, unreadable reasons, allowed media types and
 * storage operations; never an organisation, title or id.
 */
export function createWorkerIngestionMetrics(registry: Registry) {
  const counter = <L extends string>(name: string, help: string, labelNames: readonly L[]) =>
    new Counter({ name, help, labelNames, registers: [registry] });
  const histogram = <L extends string>(
    name: string,
    help: string,
    labelNames: readonly L[],
    buckets = SECONDS,
  ) => new Histogram({ name, help, labelNames, buckets, registers: [registry] });
  return {
    syncs: counter('ingestion_syncs_total', 'Syncs by kind, trigger and outcome', [
      'kind',
      'trigger',
      'outcome',
    ]),
    syncDuration: histogram('ingestion_sync_duration_seconds', 'Sync duration by kind', ['kind']),
    documentsChanged: counter('ingestion_documents_changed_total', 'Documents changed, by kind', [
      'kind',
    ]),
    documentsSkipped: counter(
      'ingestion_documents_skipped_total',
      'Documents skipped, by kind and code',
      ['kind', 'code'],
    ),
    contentChangedPublished: counter(
      'ingestion_content_changed_published_total',
      'content.changed events published, by kind',
      ['kind'],
    ),
    saveToJob: histogram(
      'ingestion_save_to_job_seconds',
      "Time from a document's save at its source to its content.changed job, by kind",
      ['kind'],
      [10, 30, 60, 120, 300, 600, 1800, 3600, 86_400],
    ),
    uploads: counter('ingestion_uploads_total', 'Upload processing outcomes', ['outcome']),
    extractionDuration: histogram(
      'ingestion_extraction_duration_seconds',
      'Text extraction duration by media type',
      ['mediaType'],
    ),
    // U13 NFR6.11: one count per import reaching refused, done or failed; nothing else labelled.
    exportImports: counter('ingestion_export_imports_total', 'Export imports finished, by result', [
      'result',
    ]),
    storageErrors: counter(
      'ingestion_storage_errors_total',
      'Object-store calls that failed after retries, by operation',
      ['operation'],
    ),
  };
}

export type WorkerIngestionMetrics = ReturnType<typeof createWorkerIngestionMetrics>;

/** U9 observability design: the worker records only its model calls (fixed-enum labels). */
export function createWorkerExtractionMetrics(registry: Registry) {
  return {
    modelCalls:
      (registry.getSingleMetric('extraction_model_calls_total') as
        Counter<'call' | 'result'> | undefined) ??
      new Counter({
        name: 'extraction_model_calls_total',
        help: 'Extraction model calls by call and result',
        labelNames: ['call', 'result'] as const,
        registers: [registry],
      }),
  };
}
