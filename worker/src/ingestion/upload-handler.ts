/**
 * `upload.process` (W8 steps 4 and 5; BR5.3, BR5.4, BR6.1; security design, Uploads and
 * extraction; NFR5.8, NFR10.3): asks api for the upload's keys, downloads the file by stream into
 * a fresh scratch folder, runs `ce-extract` there with an empty environment (never a shell),
 * kills it at 60 seconds, normalises and hashes the text (BR3.6), writes it to the key api
 * assigned, and reports the result. Anything other than the tool's one JSON line is `damaged`.
 * The scratch folder is removed whatever happens. A store that cannot be reached is reported (so
 * api's alert counts it) and the job retries; on its last attempt the upload is `damaged`.
 */
import { createWriteStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { hashText } from '@ce/api/ingestion/content-hash';
import { createIngestionLog } from '@ce/api/ingestion/log';
import {
  countingStore,
  ObjectKeyError,
  StorageError,
  type ObjectStore,
} from '@ce/api/ingestion/object-store';
import {
  uploadJobPayload,
  type UploadResultBody,
  type UploadTaskAnswer,
} from '@ce/api/ingestion/wire';
import type { Job } from '@ce/api/jobs/job-queue';
import type { WorkerIngestionMetrics } from '../metrics.ts';
import type { IngestionApiClient } from './api-client.ts';
import {
  EXTRACT_BINARY,
  EXTRACT_KILL_MS,
  runTool,
  scratchFolder,
  type Extracted,
} from './extract.ts';

export { EXTRACT_BINARY, EXTRACT_KILL_MS };

export interface UploadHandlerDeps {
  api: IngestionApiClient;
  store: ObjectStore;
  extractBinary?: string;
  killAfterMs?: number;
  /** Parent of the per-file scratch folders (default: the system temporary folder). */
  scratchRoot?: string;
  log?: (line: Record<string, unknown>) => void;
  metrics?: WorkerIngestionMetrics;
}

export function createUploadHandler(deps: UploadHandlerDeps) {
  const log = createIngestionLog(deps.log ?? ((line) => console.log(JSON.stringify(line))));
  const binary = deps.extractBinary ?? EXTRACT_BINARY;
  const killAfterMs = deps.killAfterMs ?? EXTRACT_KILL_MS;
  const m = deps.metrics;
  const objectStore = m
    ? countingStore(deps.store, (operation) => m.storageErrors.inc({ operation }))
    : deps.store;

  return async (job: Job) => {
    const parsed = uploadJobPayload.safeParse(job.payload);
    if (!parsed.success) throw new Error('invalid-payload');
    const { sourceDocumentId } = parsed.data;
    const org = job.organisationId;
    const report = (body: UploadResultBody) =>
      deps.api.call<{ status: string }>(
        org,
        'POST',
        `/internal/ingestion/uploads/${sourceDocumentId}/result`,
        body,
      );

    const task = await deps.api.call<UploadTaskAnswer>(
      org,
      'GET',
      `/internal/ingestion/uploads/${sourceDocumentId}`,
    );
    if (task.action !== 'run') return;
    const store = objectStore.forOrganisation(org);
    const started = Date.now();
    const outcome = (value: string) => m?.uploads.inc({ outcome: value });
    // The canonical path: the tool refuses paths whose folders differ once resolved.
    const folder = await scratchFolder(deps.scratchRoot);
    try {
      let extracted: Extracted;
      try {
        await pipeline(
          await store.getStream(task.objectKey),
          createWriteStream(join(folder, 'input')),
        );
        const extracting = performance.now();
        extracted = await runTool(binary, folder, killAfterMs);
        m?.extractionDuration.observe(
          { mediaType: task.mediaType },
          (performance.now() - extracting) / 1000,
        );
      } catch (error) {
        if (!(error instanceof StorageError)) throw error;
        outcome('storage-error');
        await report({ outcome: 'storage-error' });
        if (job.attempts < job.maxAttempts) throw error;
        extracted = { ok: false, reason: 'damaged' };
      }
      const hashed = extracted.ok ? hashText(extracted.text) : null;
      if (!hashed) {
        const reason = extracted.ok ? 'no-text' : extracted.reason;
        outcome(reason);
        await report({ outcome: 'unreadable', reason });
        log('upload.processed', { organisationId: org, sourceDocumentId, outcome: reason });
        return;
      }
      try {
        await store.put(task.textKey, hashed.text, { contentType: 'text/plain; charset=utf-8' });
      } catch (error) {
        if (error instanceof StorageError) {
          outcome('storage-error');
          await report({ outcome: 'storage-error' });
        }
        throw error;
      }
      outcome('readable');
      await report({
        outcome: 'readable',
        contentHash: hashed.hash,
        textKey: task.textKey,
        excerptIndex: hashed.index,
        textLength: hashed.length,
      });
      log('upload.processed', {
        organisationId: org,
        sourceDocumentId,
        outcome: 'active',
        durationMs: Date.now() - started,
      });
    } catch (error) {
      // A file gone from the store cannot be read: that upload is damaged, not retried.
      if (error instanceof ObjectKeyError && error.code === 'not-found') {
        outcome('damaged');
        await report({ outcome: 'unreadable', reason: 'damaged' });
        return;
      }
      throw error;
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  };
}
