/**
 * `export.scan` and `export.import` (U13 W5; BR5.3, BR6.4; NFR4.15, NFR5.35, NFR10.12; security
 * design, Reading the stored zip, Memory and Run lifecycle). Each job asks api for its import row,
 * then runs the connector's `readExport` in a worker thread with a capped heap (`export-thread.ts`).
 * The thread never touches the store: this side answers its reads from the row's own object key,
 * after checking each read, and transfers the bytes. A scan reports the projects found (or the
 * refusal); an import opens an `export` sync run, commits the thread's pages one at a time
 * through U8's page check and commit, renews the run's claim every 2 minutes while the thread
 * makes progress, and finishes the run with the import's counts and problems. Every way out
 * stops the thread and the timer. Running out of memory ends only the thread; the import fails.
 */
import { Worker } from 'node:worker_threads';
import { checkDocument } from '@ce/connectors/check';
import { hashText } from '@ce/api/ingestion/content-hash';
import { createIngestionLog } from '@ce/api/ingestion/log';
import { countingStore, StorageError, type ObjectStore } from '@ce/api/ingestion/object-store';
import {
  exportJobPayload,
  type ExportTaskAnswer,
  type FinishBody,
  type PageCommitBody,
} from '@ce/api/ingestion/wire';
import type { Job } from '@ce/api/jobs/job-queue';
import { DeferError } from '@ce/api/jobs/runner';
import type { WorkerIngestionMetrics } from '../metrics.ts';
import type { IngestionApiClient } from './api-client.ts';
import type { FromThread, ThreadInput, ToThread } from './export-thread.ts';

export const RENEW_EVERY_MS = 2 * 60_000;
/** No read or page from the thread for this long: it is stuck. */
export const WATCHDOG_MS = 10 * 60_000;
export const EXPORT_BUSY_DEFER_MS = 60_000;
/** The thread's heap: 192 MB of the import's 256 MB (security design, Memory). */
export const EXPORT_RESOURCE_LIMITS = { maxOldGenerationSizeMb: 176, maxYoungGenerationSizeMb: 16 };
const MAX_READ = 8 * 1024 * 1024;
const MAX_PROBLEMS = 1000;

/** The fixed reasons an import fails with here (NFR6.11: never content from the export). */
export const THREAD_REASONS = {
  unreadable: 'the export could not be read',
  memory: 'the export needs more memory than an import may use',
  stalled: 'the import stopped making progress',
  claimLost: 'the import lost its claim on the connection',
  couldNotStart: 'the import could not start',
  storage: 'the file store could not be reached',
  error: 'the import stopped with an error',
} as const;

/** What the handler needs of a thread; a `Worker` is one. */
export interface ExportThread {
  postMessage(m: ToThread, transfer?: readonly ArrayBuffer[]): void;
  on(event: 'message', cb: (m: FromThread) => void): unknown;
  on(event: 'error', cb: (e: Error) => void): unknown;
  on(event: 'exit', cb: (code: number) => void): unknown;
  terminate(): Promise<number>;
}

export interface ExportHandlerDeps {
  api: IngestionApiClient;
  store: ObjectStore;
  testConnector: boolean;
  metrics?: WorkerIngestionMetrics;
  log?: (line: Record<string, unknown>) => void;
  /** Tests run the thread in-process or by hand; production starts a `Worker`. */
  startThread?: (input: ThreadInput) => ExportThread;
  resourceLimits?: typeof EXPORT_RESOURCE_LIMITS;
}

type Ended = Extract<FromThread, { type: 'done' }>;
type Outcome = { kind: 'done'; end: Ended } | { kind: 'refused' | 'failed'; reason: string };
type Problem = Ended['problems'][number];
type Run = Extract<ExportTaskAnswer, { action: 'run' }>;

const failed = (reason: string): Outcome => ({ kind: 'failed', reason });

export function createExportHandler(d: ExportHandlerDeps) {
  const log = createIngestionLog(d.log ?? ((line) => console.log(JSON.stringify(line))));
  const m = d.metrics;
  const objectStore = m
    ? countingStore(d.store, (operation) => m.storageErrors.inc({ operation }))
    : d.store;
  const startThread =
    d.startThread ??
    ((input: ThreadInput) =>
      new Worker(new URL('./export-thread.ts', import.meta.url), {
        workerData: { ...input, exportThread: true },
        resourceLimits: d.resourceLimits ?? EXPORT_RESOURCE_LIMITS,
      }) as unknown as ExportThread);
  const counted = (result: 'done' | 'refused' | 'failed', moved: boolean | undefined) => {
    if (moved) m?.exportImports.inc({ result });
  };

  /** Runs the thread to its end; `onPage` commits a page (then the thread is acknowledged). */
  function drive(
    thread: ExportThread,
    task: Run,
    org: string,
    onPage:
      ((documents: Extract<FromThread, { type: 'page' }>['documents']) => Promise<void>) | null,
    renew: (() => Promise<unknown>) | null,
  ) {
    const store = objectStore.forOrganisation(org);
    return new Promise<Outcome>((resolve) => {
      let settled = false;
      let lastProgress = Date.now();
      let chain = Promise.resolve();
      const settle = (o: Outcome) => {
        if (settled) return;
        settled = true;
        clearInterval(timer);
        resolve(o);
      };
      const later = (step: () => Promise<void> | void) => {
        chain = chain
          .then(async () => {
            if (!settled) await step();
          })
          .catch((e: unknown) =>
            settle(
              failed(e instanceof StorageError ? THREAD_REASONS.storage : THREAD_REASONS.error),
            ),
          );
      };

      thread.on('message', (msg) => {
        lastProgress = Date.now();
        later(async () => {
          if (msg.type === 'read') {
            const { offset, length } = msg;
            // The key is the row's; the thread chooses only an in-bounds range.
            const ok =
              Number.isInteger(offset) &&
              Number.isInteger(length) &&
              offset >= 0 &&
              length >= 1 &&
              length <= MAX_READ &&
              offset + length <= task.sizeBytes;
            if (!ok) return settle(failed(THREAD_REASONS.unreadable));
            const bytes = await store.getRange(task.objectKey, offset, length);
            // Transfer only a buffer of its own (never a slice of a shared pool).
            const own =
              bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
                ? bytes
                : bytes.slice();
            thread.postMessage({ type: 'bytes', id: msg.id, bytes: own }, [
              own.buffer as ArrayBuffer,
            ]);
          } else if (msg.type === 'page') {
            if (!onPage) return settle(failed(THREAD_REASONS.error));
            await onPage(msg.documents);
            thread.postMessage({ type: 'ack' });
          } else if (msg.type === 'done') settle({ kind: 'done', end: msg });
          else if (msg.type === 'refused') settle({ kind: 'refused', reason: msg.reason });
          else settle(failed(THREAD_REASONS.error));
        });
      });
      thread.on('error', (e) =>
        settle(
          failed(
            (e as { code?: string }).code === 'ERR_WORKER_OUT_OF_MEMORY'
              ? THREAD_REASONS.memory
              : THREAD_REASONS.error,
          ),
        ),
      );
      // After any message still being handled.
      thread.on('exit', () => later(() => settle(failed(THREAD_REASONS.error))));
      const timer = setInterval(() => {
        if (Date.now() - lastProgress >= WATCHDOG_MS) return settle(failed(THREAD_REASONS.stalled));
        renew?.().catch(() => settle(failed(THREAD_REASONS.claimLost)));
      }, RENEW_EVERY_MS);
    });
  }

  async function scan(org: string, id: string, task: Run) {
    const thread = startThread({
      kindId: task.kindId,
      mode: 'scan',
      projectsChosen: [],
      size: task.sizeBytes,
      testConnector: d.testConnector,
    });
    let outcome: Outcome;
    try {
      outcome = await drive(thread, task, org, null, null);
    } finally {
      await thread.terminate();
    }
    if (outcome.kind === 'done') {
      await d.api.exportScanResult(org, id, {
        outcome: 'choosing',
        projects: outcome.end.projects,
      });
    } else if (outcome.kind === 'refused') {
      const r = await d.api.exportScanResult(org, id, {
        outcome: 'refused',
        reason: outcome.reason,
      });
      counted('refused', r.moved);
    } else counted('failed', (await d.api.exportFail(org, id, outcome.reason)).moved);
  }

  async function importExport(org: string, id: string, task: Run) {
    const start = await d.api.startRun(org, task.connectionId, 'export', id);
    if (start.action === 'busy')
      throw new DeferError(new Date(Date.now() + EXPORT_BUSY_DEFER_MS), 'connection-busy');
    if (start.action === 'skip') {
      counted('failed', (await d.api.exportFail(org, id, THREAD_REASONS.couldNotStart)).moved);
      return;
    }
    const runId = start.syncRunId;
    const started = performance.now();
    const store = objectStore.forOrganisation(org);
    const counts = { seen: 0, imported: 0, unchanged: 0, storageErrors: 0 };
    const mine: Problem[] = [];

    async function commitPage(documents: Extract<FromThread, { type: 'page' }>['documents']) {
      counts.seen += documents.length;
      const ready = [];
      for (const { scopeId, ...fetched } of documents) {
        const checked = checkDocument(fetched);
        const title = fetched.title.slice(0, 500);
        if (!checked.ok) {
          mine.push({ title, reason: 'contract-violation' });
          continue;
        }
        const hash = hashText(checked.doc.text ?? '');
        if (!hash) {
          mine.push({ title, reason: 'empty' });
          continue;
        }
        ready.push({ scopeId, doc: checked.doc, hash });
      }
      if (ready.length === 0) return;
      const plan = await d.api.pageCheck(org, runId, {
        entries: ready.map((r) => ({
          externalId: r.doc.externalId,
          contentHash: r.hash.hash,
          hasRaw: false,
        })),
      });
      const byId = new Map(ready.map((r) => [r.doc.externalId, r]));
      const entries: PageCommitBody['entries'] = [];
      for (const p of plan.entries) {
        const r = byId.get(p.externalId);
        if (!r || p.action === 'delete') continue;
        const metadata = {
          kind: r.doc.kind,
          title: (r.doc.title.trim() || p.externalId).slice(0, 500),
          url: r.doc.url ?? null,
          author: r.doc.author ?? null,
          sourceTimestamp: new Date(r.doc.sourceTimestamp).toISOString(),
        };
        if (p.action === 'unchanged') {
          counts.unchanged += 1;
          entries.push({
            externalId: p.externalId,
            action: 'unchanged',
            sourceDocumentId: p.sourceDocumentId,
            scopeId: r.scopeId,
            metadata,
          });
          continue;
        }
        // NFR10.2: objects first; a crash before the commit leaves only orphans.
        try {
          await store.put(p.textKey, r.hash.text, { contentType: 'text/plain; charset=utf-8' });
        } catch (error) {
          if (error instanceof StorageError) counts.storageErrors += 1;
          throw error;
        }
        entries.push({
          externalId: p.externalId,
          action: 'store',
          sourceDocumentId: p.sourceDocumentId,
          scopeId: r.scopeId,
          metadata,
          contentHash: r.hash.hash,
          textKey: p.textKey,
          rawKey: null,
          excerptIndex: r.hash.index,
          textLength: r.hash.length,
          mediaType: null,
          byteSize: null,
        });
      }
      const committed = await d.api.pageCommit(org, runId, { entries, nextCursor: null });
      counts.imported += committed.changed;
      m?.documentsChanged.inc({ kind: task.kindId }, committed.changed);
      m?.contentChangedPublished.inc({ kind: task.kindId }, committed.changed);
    }

    const thread = startThread({
      kindId: task.kindId,
      mode: 'import',
      projectsChosen: task.projectsChosen,
      size: task.sizeBytes,
      testConnector: d.testConnector,
    });
    let outcome: Outcome;
    try {
      outcome = await drive(thread, task, org, commitPage, () => d.api.renewRun(org, runId));
    } finally {
      await thread.terminate();
    }

    const fromThread = outcome.kind === 'done' ? outcome.end : null;
    const all = [...(fromThread?.problems ?? []), ...mine];
    const moreProblems = (fromThread?.moreProblems ?? 0) + Math.max(0, all.length - MAX_PROBLEMS);
    const skippedCodes: Record<string, number> = {};
    for (const p of all) skippedCodes[p.reason] = (skippedCodes[p.reason] ?? 0) + 1;
    const skipped = all.length + (fromThread?.moreProblems ?? 0);
    const body: FinishBody = {
      documentsSeen: counts.seen,
      documentsFetched: counts.seen,
      documentsChanged: counts.imported,
      documentsSkipped: skipped,
      skippedCodes,
      failure:
        outcome.kind === 'done'
          ? null
          : { kind: 'passing', code: 'export-failed', message: outcome.reason },
      continue: false,
      storageErrors: counts.storageErrors,
      durationMs: Math.round(performance.now() - started),
      exportImport: {
        counts: {
          conversations: fromThread?.summary.conversations ?? 0,
          imported: counts.imported,
          unchanged: counts.unchanged,
          skipped,
          outsideProjects: fromThread?.summary.outsideProjects ?? 0,
        },
        problems: all.slice(0, MAX_PROBLEMS),
        moreProblems,
      },
    };
    try {
      const answer = await d.api.finish(org, runId, body);
      if (answer.exportStatus) counted(answer.exportStatus, true);
    } catch {
      // api unreachable: the claim lapses, and the clean-up fails the import after 2 hours.
      log('job.failed', { organisationId: org, syncRunId: runId, code: 'finish-failed' });
    }
  }

  return async function handleExport(job: Job): Promise<void> {
    const parsed = exportJobPayload.safeParse(job.payload);
    if (!parsed.success)
      throw Object.assign(new Error(`${job.type} needs { exportImportId }`), {
        code: 'invalid-payload',
        retryable: false,
      });
    const id = parsed.data.exportImportId;
    const org = job.organisationId;
    const task = await d.api.exportTask(org, id);
    if (task.action !== 'run') return;
    // A retried or duplicate job finds the row moved on, and stops.
    if (job.type === 'export.scan') {
      if (task.status === 'scanning') await scan(org, id, task);
    } else if (task.status === 'importing') await importExport(org, id, task);
  };
}
