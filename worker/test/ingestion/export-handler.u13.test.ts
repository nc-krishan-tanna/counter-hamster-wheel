import { randomBytes, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { MessageChannel } from 'node:worker_threads';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Registry } from 'prom-client';
import type { ObjectStore } from '@ce/api/ingestion/object-store';
import type { Job } from '@ce/api/jobs/job-queue';
import { DeferError } from '@ce/api/jobs/runner';
import type { ExportTaskAnswer, FinishBody, PageCommitBody } from '@ce/api/ingestion/wire';
import { CHATGPT_KIND } from '@ce/connectors/chatgpt/index';
import { chat, conversation, exportZip } from '../../../connectors/test/chatgpt/export-fixtures.ts';
import { bytesOf } from '../../../connectors/test/chatgpt/zip-writer.ts';
import { createWorkerIngestionMetrics } from '../../src/metrics.ts';
import { ApiCallError, type IngestionApiClient } from '../../src/ingestion/api-client.ts';
import {
  EXPORT_BUSY_DEFER_MS,
  EXPORT_RESOURCE_LIMITS,
  RENEW_EVERY_MS,
  THREAD_REASONS,
  WATCHDOG_MS,
  createExportHandler,
  type ExportHandlerDeps,
  type ExportThread,
} from '../../src/ingestion/export-handler.ts';
import { runExport, type ThreadInput } from '../../src/ingestion/export-thread.ts';
import { workerIngestion } from '../../src/ingestion/index.ts';

const ORG = randomUUID();
const CONNECTION = randomUUID();
const P1 = 'g-p-0123456789abcdef1';
const P2 = 'g-p-fedcba9876543210';
const KEY = `${ORG}/exports/${randomUUID()}.zip`;

/** A store holding one zip; ranged reads and text writes are recorded. */
function storeOf(zip: Buffer) {
  const ranges: [string, number, number][] = [];
  const puts = new Map<string, string>();
  const store = {
    forOrganisation: (org: string) => {
      expect(org).toBe(ORG);
      return {
        async getRange(key: string, start: number, length: number) {
          ranges.push([key, start, length]);
          if (key !== KEY) throw new Error('unknown key');
          return new Uint8Array(zip.subarray(start, start + length));
        },
        async put(key: string, body: string) {
          puts.set(key, body);
        },
      };
    },
  } as unknown as ObjectStore;
  return { store, ranges, puts };
}

/** api's export routes, played by a fake that records each call. */
function fakeApi(
  task: ExportTaskAnswer,
  o: {
    start?: Awaited<ReturnType<IngestionApiClient['startRun']>>;
    unchanged?: Set<string>;
    moved?: boolean;
    renew?: () => void;
  } = {},
) {
  const calls: [string, ...unknown[]][] = [];
  const commits: PageCommitBody[] = [];
  let finished: FinishBody | undefined;
  const api = {
    async exportTask(_org: string, id: string) {
      calls.push(['task', id]);
      return task;
    },
    async startRun(_org: string, connectionId: string, trigger: string, exportImportId?: string) {
      calls.push(['start', connectionId, trigger, exportImportId]);
      return o.start ?? { action: 'run', syncRunId: 'run-1' };
    },
    async renewRun(_org: string, syncRunId: string) {
      calls.push(['renew', syncRunId]);
      o.renew?.();
      return { renewed: true };
    },
    async pageCheck(_org: string, _run: string, body: { entries: { externalId: string }[] }) {
      calls.push(['page-check', body.entries.length]);
      return {
        entries: body.entries.map((e) =>
          o.unchanged?.has(e.externalId)
            ? { externalId: e.externalId, action: 'unchanged', sourceDocumentId: randomUUID() }
            : {
                externalId: e.externalId,
                action: 'store',
                sourceDocumentId: randomUUID(),
                textKey: `${ORG}/text/${e.externalId}`,
                rawKey: null,
              },
        ),
      };
    },
    async pageCommit(_org: string, _run: string, body: PageCommitBody) {
      calls.push(['page-commit', body.entries.length]);
      commits.push(body);
      return { changed: body.entries.filter((e) => e.action === 'store').length };
    },
    async finish(_org: string, run: string, body: FinishBody) {
      calls.push(['finish', run]);
      finished = body;
      return {
        outcome: body.failure ? 'failed' : 'ok',
        health: 'ok',
        ...(o.moved === false ? {} : { exportStatus: body.failure ? 'failed' : 'done' }),
      };
    },
    async exportScanResult(_org: string, id: string, body: unknown) {
      calls.push(['scan-result', id, body]);
      return { moved: o.moved ?? true };
    },
    async exportFail(_org: string, id: string, reason: string) {
      calls.push(['fail', id, reason]);
      return { moved: o.moved ?? true };
    },
  } as unknown as IngestionApiClient;
  return { api, calls, commits, finished: () => finished };
}

const task = (zip: Buffer, over: Partial<ExportTaskAnswer & { action: 'run' }> = {}) =>
  ({
    action: 'run',
    status: 'importing',
    connectionId: CONNECTION,
    kindId: CHATGPT_KIND,
    objectKey: KEY,
    sizeBytes: zip.length,
    projectsChosen: [`project:${P1}`],
    ...over,
  }) as ExportTaskAnswer;

const job = (type: 'export.scan' | 'export.import', id = randomUUID()): Job => ({
  jobId: `${type}/${id}`,
  organisationId: ORG,
  type,
  version: 1,
  payload: { exportImportId: id },
  attempts: 1,
  maxAttempts: 1,
  createdAt: new Date(),
  runAfter: new Date(),
});

/** The thread run in this process over a MessageChannel (the handler cannot tell). */
function inProcess(input: ThreadInput): ExportThread {
  const { port1, port2 } = new MessageChannel();
  const thread = Object.assign(new EventEmitter(), {
    postMessage: (m: unknown, transfer?: readonly ArrayBuffer[]) =>
      port1.postMessage(m, transfer as ArrayBuffer[]),
    async terminate() {
      port1.close();
      port2.close();
      thread.emit('exit', 1);
      return 1;
    },
  });
  port1.on('message', (m) => thread.emit('message', m));
  void runExport(port2, input).catch((e: unknown) => thread.emit('error', e));
  return thread as unknown as ExportThread;
}

/** A thread the test drives by hand. */
function stubThread() {
  const thread = Object.assign(new EventEmitter(), {
    posted: [] as unknown[],
    terminated: false,
    postMessage(m: unknown) {
      thread.posted.push(m);
    },
    async terminate() {
      thread.terminated = true;
      thread.emit('exit', 1);
      return 1;
    },
  });
  return thread;
}

const counter = async (registry: Registry) =>
  (
    ((await registry.getSingleMetric('ingestion_export_imports_total')?.get())?.values ?? []) as {
      labels: { result: string };
      value: number;
    }[]
  ).map((v) => [v.labels.result, v.value]);

function handler(over: Partial<ExportHandlerDeps> & Pick<ExportHandlerDeps, 'api' | 'store'>) {
  const registry = new Registry();
  const metrics = createWorkerIngestionMetrics(registry);
  const handle = createExportHandler({
    testConnector: false,
    startThread: inProcess,
    metrics,
    log: () => {},
    ...over,
  });
  return { handle, registry };
}

const sample = () =>
  bytesOf(exportZip([chat('c-1', P1), chat('c-2', P1), chat('c-3', P2), chat('c-4', null)]));

afterEach(() => {
  vi.useRealTimers();
});

/** U13 W5, BR5.3, BR6.4, NFR4.15, NFR10.12: the export jobs in the worker. */
describe('export.scan', () => {
  it('moves scanning to choosing with the projects found; reads only the row key', async () => {
    const zip = sample();
    const { store, ranges } = storeOf(zip);
    const a = fakeApi(task(zip, { status: 'scanning', projectsChosen: [] }));
    const { handle, registry } = handler({ api: a.api, store });
    const j = job('export.scan');
    await handle(j);
    const result = a.calls.find((c) => c[0] === 'scan-result');
    expect(result?.[2]).toMatchObject({
      outcome: 'choosing',
      projects: [
        { scopeId: `project:${P1}`, conversations: 2 },
        { scopeId: `project:${P2}`, conversations: 1 },
      ],
    });
    expect(ranges.length).toBeGreaterThan(0);
    expect(ranges.every(([k]) => k === KEY)).toBe(true);
    expect(a.calls.some((c) => c[0] === 'start')).toBe(false);
    expect(await counter(registry)).toEqual([]);
  });

  it('a refused export moves to refused with the reason and counts once', async () => {
    const zip = Buffer.from('not a zip U13-MARKER-DO-NOT-LEAK');
    const { store } = storeOf(zip);
    const a = fakeApi(task(zip, { status: 'scanning' }));
    const { handle, registry } = handler({ api: a.api, store });
    await handle(job('export.scan'));
    expect(a.calls.find((c) => c[0] === 'scan-result')?.[2]).toEqual({
      outcome: 'refused',
      reason: 'not a zip',
    });
    expect(await counter(registry)).toEqual([['refused', 1]]);
  });

  it('a retried scan that finds the row moved on stops without reading', async () => {
    const zip = sample();
    const { store, ranges } = storeOf(zip);
    const a = fakeApi(task(zip, { status: 'choosing' }));
    const { handle } = handler({ api: a.api, store });
    await handle(job('export.scan'));
    expect(a.calls.map((c) => c[0])).toEqual(['task']);
    expect(ranges).toEqual([]);
    const skipped = fakeApi({ action: 'skip', reason: 'done' });
    await handler({ api: skipped.api, store }).handle(job('export.scan'));
    expect(skipped.calls.map((c) => c[0])).toEqual(['task']);
  });

  it('counts nothing when the move is refused (another writer won)', async () => {
    const zip = Buffer.from('not a zip');
    const { store } = storeOf(zip);
    const a = fakeApi(task(zip, { status: 'scanning' }), { moved: false });
    const { handle, registry } = handler({ api: a.api, store });
    await handle(job('export.scan'));
    expect(await counter(registry)).toEqual([]);
  });
});

describe('export.import', () => {
  it('starts an export run, pages through check and commit, finishes with counts', async () => {
    const zip = sample();
    const { store, puts } = storeOf(zip);
    const a = fakeApi(task(zip));
    const { handle, registry } = handler({ api: a.api, store });
    const j = job('export.import');
    await handle(j);
    expect(a.calls[1]).toEqual([
      'start',
      CONNECTION,
      'export',
      (j.payload as { exportImportId: string }).exportImportId,
    ]);
    expect(a.calls.map((c) => c[0])).toEqual([
      'task',
      'start',
      'page-check',
      'page-commit',
      'finish',
    ]);
    const stored = a.commits.flatMap((c) => c.entries);
    expect(stored.map((e) => [e.externalId, e.action, 'scopeId' in e && e.scopeId])).toEqual([
      ['conv:c-1:2026-12-01', 'store', `project:${P1}`],
      ['conv:c-2:2026-12-01', 'store', `project:${P1}`],
    ]);
    expect(a.commits[0]?.nextCursor).toBeNull();
    expect([...puts.keys()]).toEqual([
      `${ORG}/text/conv:c-1:2026-12-01`,
      `${ORG}/text/conv:c-2:2026-12-01`,
    ]);
    const body = a.finished();
    expect(body?.failure).toBeNull();
    expect(body?.continue).toBe(false);
    expect(body?.exportImport).toEqual({
      counts: { conversations: 4, imported: 2, unchanged: 0, skipped: 0, outsideProjects: 2 },
      problems: [],
      moreProblems: 0,
    });
    expect(await counter(registry)).toEqual([['done', 1]]);
  });

  it('the same export again: every day unchanged, nothing written', async () => {
    const zip = sample();
    const { store, puts } = storeOf(zip);
    const a = fakeApi(task(zip), {
      unchanged: new Set(['conv:c-1:2026-12-01', 'conv:c-2:2026-12-01']),
    });
    await handler({ api: a.api, store }).handle(job('export.import'));
    expect(puts.size).toBe(0);
    expect(a.finished()?.exportImport?.counts).toMatchObject({ imported: 0, unchanged: 2 });
  });

  it('a busy connection defers the job by 60 seconds', async () => {
    const zip = sample();
    const { store } = storeOf(zip);
    const a = fakeApi(task(zip), { start: { action: 'busy' } });
    const before = Date.now();
    const error = await handler({ api: a.api, store })
      .handle(job('export.import'))
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DeferError);
    const until = (error as DeferError).until.getTime();
    expect(until).toBeGreaterThanOrEqual(before + EXPORT_BUSY_DEFER_MS);
    expect(EXPORT_BUSY_DEFER_MS).toBe(60_000);
  });

  it('a skipped start fails the import with a fixed reason', async () => {
    const zip = sample();
    const { store } = storeOf(zip);
    const a = fakeApi(task(zip), { start: { action: 'skip', reason: 'disabled' } });
    const { handle, registry } = handler({ api: a.api, store });
    const j = job('export.import');
    await handle(j);
    expect(a.calls.at(-1)).toEqual([
      'fail',
      (j.payload as { exportImportId: string }).exportImportId,
      THREAD_REASONS.couldNotStart,
    ]);
    expect(await counter(registry)).toEqual([['failed', 1]]);
  });

  it('a row no longer importing stops before starting a run', async () => {
    const zip = sample();
    const { store } = storeOf(zip);
    const a = fakeApi(task(zip, { status: 'choosing' }));
    await handler({ api: a.api, store }).handle(job('export.import'));
    expect(a.calls.map((c) => c[0])).toEqual(['task']);
  });

  it('renews the claim every 2 minutes while the thread makes progress; a lost claim fails it', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    const zip = sample();
    const { store } = storeOf(zip);
    let renewals = 0;
    const a = fakeApi(task(zip), {
      renew: () => {
        renewals += 1;
        if (renewals === 3) throw new ApiCallError(409, 'conflict');
      },
    });
    const thread = stubThread();
    const { handle } = handler({
      api: a.api,
      store,
      startThread: () => thread as unknown as ExportThread,
    });
    const running = handle(job('export.import'));
    const progress = () => thread.emit('message', { type: 'read', id: 1, offset: 0, length: 1 });
    await vi.advanceTimersByTimeAsync(0);
    progress();
    await vi.advanceTimersByTimeAsync(RENEW_EVERY_MS);
    expect(renewals).toBe(1);
    progress();
    await vi.advanceTimersByTimeAsync(RENEW_EVERY_MS);
    expect(renewals).toBe(2);
    progress();
    await vi.advanceTimersByTimeAsync(RENEW_EVERY_MS);
    await running;
    expect(renewals).toBe(3);
    expect(thread.terminated).toBe(true);
    expect(a.finished()?.failure).toMatchObject({ message: THREAD_REASONS.claimLost });
    expect(vi.getTimerCount()).toBe(0);
    expect(RENEW_EVERY_MS).toBe(2 * 60_000);
  });

  it('no progress for 10 minutes stops the thread and fails the import', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    const zip = sample();
    const { store } = storeOf(zip);
    const a = fakeApi(task(zip));
    const thread = stubThread();
    const { handle } = handler({
      api: a.api,
      store,
      startThread: () => thread as unknown as ExportThread,
    });
    const running = handle(job('export.import'));
    await vi.advanceTimersByTimeAsync(WATCHDOG_MS + RENEW_EVERY_MS);
    await running;
    expect(thread.terminated).toBe(true);
    expect(a.finished()?.failure).toMatchObject({ message: THREAD_REASONS.stalled });
    expect(vi.getTimerCount()).toBe(0);
    expect(WATCHDOG_MS).toBe(10 * 60_000);
  });

  it.each([
    ['a non-integer offset', { offset: 1.5, length: 10 }],
    ['a negative offset', { offset: -1, length: 10 }],
    ['a zero length', { offset: 0, length: 0 }],
    ['a read over 8 MB', { offset: 0, length: 8 * 1024 * 1024 + 1 }],
    ['a read past the end', { offset: 10, length: 1_000_000_000 }],
  ])('%s stops the thread and fails the import', async (_name, read) => {
    const zip = sample();
    const { store, ranges } = storeOf(zip);
    const a = fakeApi(task(zip));
    const thread = stubThread();
    const { handle } = handler({
      api: a.api,
      store,
      startThread: () => {
        setImmediate(() => thread.emit('message', { type: 'read', id: 0, ...read }));
        return thread as unknown as ExportThread;
      },
    });
    await handle(job('export.import'));
    expect(ranges).toEqual([]);
    expect(thread.terminated).toBe(true);
    expect(a.finished()?.failure).toMatchObject({ message: THREAD_REASONS.unreadable });
  });

  it('answers a good read from the row key with the exact bytes', async () => {
    const zip = sample();
    const { store, ranges } = storeOf(zip);
    const a = fakeApi(task(zip));
    const thread = stubThread();
    const { handle } = handler({
      api: a.api,
      store,
      startThread: () => {
        setImmediate(() => {
          thread.emit('message', { type: 'read', id: 7, offset: 2, length: 4 });
          setTimeout(() => thread.emit('message', { type: 'error' }), 20);
        });
        return thread as unknown as ExportThread;
      },
    });
    await handle(job('export.import'));
    expect(ranges).toEqual([[KEY, 2, 4]]);
    const answer = thread.posted[0] as { type: string; id: number; bytes: Uint8Array };
    expect(answer.type).toBe('bytes');
    expect(answer.id).toBe(7);
    expect(Buffer.from(answer.bytes)).toEqual(zip.subarray(2, 6));
    expect(a.finished()?.failure).toMatchObject({ message: THREAD_REASONS.error });
  });

  it('a counted failure is not counted again when api refuses the move', async () => {
    const zip = sample();
    const { store } = storeOf(zip);
    const a = fakeApi(task(zip), { moved: false });
    const { handle, registry } = handler({ api: a.api, store });
    await handle(job('export.import'));
    expect(await counter(registry)).toEqual([]);
  });
});

describe('the export thread for real', () => {
  it('a real Worker completes a small import (the wiring), with the heap caps', async () => {
    const zip = sample();
    const { store } = storeOf(zip);
    const a = fakeApi(task(zip));
    const { handle } = handler({ api: a.api, store, startThread: undefined });
    await handle(job('export.import'));
    expect(a.finished()?.failure).toBeNull();
    expect(a.finished()?.exportImport?.counts.imported).toBe(2);
    expect(EXPORT_RESOURCE_LIMITS).toEqual({
      maxOldGenerationSizeMb: 176,
      maxYoungGenerationSizeMb: 16,
    });
  }, 30_000);

  it('running out of memory fails the import and the worker carries on', async () => {
    // A 6 MB conversation does not fit a 4 MB heap.
    const big = conversation({
      id: 'c-big',
      title: 'Generated big',
      project: P1,
      messages: [{ role: 'user', parts: ['y'.repeat(6 * 1024 * 1024)], time: 1_764_583_200 }],
    });
    const zip = bytesOf(exportZip([big]));
    const { store } = storeOf(zip);
    const a = fakeApi(task(zip));
    const { handle } = handler({
      api: a.api,
      store,
      startThread: undefined,
      resourceLimits: { maxOldGenerationSizeMb: 4, maxYoungGenerationSizeMb: 1 },
    });
    await handle(job('export.import'));
    expect(a.finished()?.failure).toMatchObject({ message: THREAD_REASONS.memory });
    // The next job on the same handler runs normally.
    const small = sample();
    const next = storeOf(small);
    const b = fakeApi(task(small));
    await handler({ api: b.api, store: next.store, startThread: undefined }).handle(
      job('export.import'),
    );
    expect(b.finished()?.failure).toBeNull();
  }, 60_000);
});

describe('the export pool', () => {
  it('is a fourth pool of one slot holding both export jobs', () => {
    const w = workerIngestion({
      objectStore: {
        endpoint: 'http://127.0.0.1:1',
        publicUrl: 'http://127.0.0.1:1',
        region: 'garage',
        bucket: 'b',
        accessKeyId: 'k',
        secretAccessKey: 's',
      },
      syncConcurrency: 4,
      uploadConcurrency: 1,
      listenerSlots: 1,
      pageSize: 100,
      extractBinary: 'ce-extract',
      apiUrl: 'http://127.0.0.1:1',
      systemToken: 't',
      keys: `1:${randomBytes(32).toString('base64')}`,
      installMode: 'hosted',
      testConnector: false,
    });
    expect(w.pools).toHaveLength(4);
    const pool = w.pools[3];
    expect(Object.keys(pool?.handlers ?? {}).sort()).toEqual(['export.import', 'export.scan']);
    expect(pool?.slots).toBe(1);
  });
});
