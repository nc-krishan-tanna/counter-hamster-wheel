/**
 * `connection.sync` (W4; BR2.4, BR3.4 to BR3.9, BR4.2; NFR4.1, NFR4.2, NFR10.1, NFR10.2): starts a
 * run through api, opens the connection's sealed credentials with its binding, lists changes page
 * by page from the saved cursor, fetches, checks (BR1.2), normalises and hashes each document,
 * asks api what to store, writes text (and raw where api gave a key) to the object store, then
 * has api commit the page with the cursor. It stops at the end of the listing, after 500
 * documents or 8 minutes (then api queues a continuation), and always reports through finish.
 * The job never fails in the queue: a failed sync is recorded on its connection, and the next
 * check is the retry (BR4.2). Logs carry ids, codes and counts only (NFR6.1).
 */
import { openKey, sealedFromJson, type Keyring } from '@ce/db/ai-key-seal';
import { checkDocument } from '@ce/connectors/check';
import {
  ConnectorError,
  MAX_RAW_BYTES,
  type ChangePage,
  type Connector,
  type Credentials,
  type OperationName,
} from '@ce/connectors/contract';
import type { InstallMode, Resolver } from '@ce/api/ai-gateway/index';
import { hashText } from '@ce/api/ingestion/content-hash';
import { runCall } from '@ce/api/ingestion/connector-fetch';
import { createIngestionLog, safeMessage } from '@ce/api/ingestion/log';
import { countingStore, StorageError, type ObjectStore } from '@ce/api/ingestion/object-store';
import { syncJobPayload, type FinishBody, type PageCommitBody } from '@ce/api/ingestion/wire';
import type { Job } from '@ce/api/jobs/job-queue';
import { DeferError } from '@ce/api/jobs/runner';
import type { WorkerIngestionMetrics } from '../metrics.ts';
import type { IngestionApiClient } from './api-client.ts';
import { extractText, type ExtractOptions } from './extract.ts';

export const BUSY_DEFER_MS = 30_000;
export const DEFAULT_LIMITS = { pageSize: 100, maxDocuments: 500, maxRunMs: 8 * 60_000 };

export interface SyncHandlerDeps {
  api: IngestionApiClient;
  store: ObjectStore;
  keyring: Keyring;
  /** The checked registry's available connectors; a kind not here is unavailable (W1 step 4). */
  connectors: readonly Connector[];
  installMode: InstallMode;
  limits?: Partial<typeof DEFAULT_LIMITS>;
  /** Test-only shorter call limits. */
  timeouts?: Partial<Record<OperationName, number>>;
  resolve?: Resolver;
  log?: (line: Record<string, unknown>) => void;
  metrics?: WorkerIngestionMetrics;
  /** U11: `ce-extract` for raw-only documents (defaults as for uploads). */
  extract?: ExtractOptions;
}

type Failure = NonNullable<FinishBody['failure']>;

class RunStop extends Error {
  readonly failure: Failure;
  constructor(failure: Failure) {
    super(failure.code);
    this.failure = failure;
  }
}

/** BR3.9: connector errors to access or passing failures with a C4 code. */
export function classify(error: unknown): Failure {
  if (error instanceof ConnectorError) {
    const message = safeMessage(error.code, error.message);
    if (error.code === 'auth-expired') return { kind: 'access', code: error.code, message };
    return {
      kind: 'passing',
      code: error.code,
      message,
      ...(error.code === 'rate-limited' && error.retryAfterSeconds !== undefined
        ? { retryAfterSeconds: Math.min(Math.max(Math.round(error.retryAfterSeconds), 0), 86_400) }
        : {}),
    };
  }
  const e = error as { code?: string; name?: string };
  if (e?.code === 'timeout' || e?.name === 'TimeoutError' || e?.name === 'AbortError')
    return { kind: 'passing', code: 'timeout', message: 'timeout' };
  if (error instanceof StorageError)
    return { kind: 'passing', code: 'storage-unavailable', message: 'storage-unavailable' };
  return { kind: 'passing', code: 'connector-error', message: 'connector-error' };
}

/** BR3.8: why one document was skipped. */
function skipCode(error: unknown): string {
  if ((error as { kind?: string })?.kind === 'oversize') return 'too-large';
  return classify(error).code;
}

export function createSyncHandler(d: SyncHandlerDeps) {
  const limits = { ...DEFAULT_LIMITS, ...d.limits };
  const byKind = new Map(d.connectors.map((c) => [c.manifest.kindId, c]));
  const log = createIngestionLog(d.log ?? ((line) => console.log(JSON.stringify(line))));
  const m = d.metrics;
  const objectStore = m
    ? countingStore(d.store, (operation) => m.storageErrors.inc({ operation }))
    : d.store;
  const callOpts = (call: OperationName) => ({
    installMode: d.installMode,
    call,
    ...(d.timeouts?.[call] !== undefined ? { timeoutMs: d.timeouts[call] } : {}),
    ...(d.resolve ? { resolve: d.resolve } : {}),
  });

  return async function handleSync(job: Job): Promise<void> {
    const parsed = syncJobPayload.safeParse(job.payload);
    if (!parsed.success)
      throw Object.assign(new Error('connection.sync needs { connectionId, trigger }'), {
        code: 'invalid-payload',
        retryable: false,
      });
    const { connectionId, trigger } = parsed.data;
    const org = job.organisationId;
    const started = performance.now();

    const start = await d.api.startRun(org, connectionId, trigger);
    if (start.action === 'skip') return;
    if (start.action === 'busy')
      throw new DeferError(new Date(Date.now() + BUSY_DEFER_MS), 'connection-busy');
    const runId = start.syncRunId;

    const counts = { seen: 0, fetched: 0, changed: 0, skipped: 0, storageErrors: 0 };
    const skippedCodes: Record<string, number> = {};
    const skip = (code: string) => {
      counts.skipped += 1;
      skippedCodes[code] = (skippedCodes[code] ?? 0) + 1;
    };
    let more = false;
    let failure: Failure | null = null;

    try {
      const connector = byKind.get(start.kindId);
      if (!connector)
        throw new RunStop({
          kind: 'connector-unavailable',
          code: 'connector-unavailable',
          message: 'connector-unavailable',
        });
      let credentials: Credentials;
      // Security design: the binding includes organisation and connection, so a copied value fails.
      const opened = start.sealedCredentials
        ? openKey(d.keyring, sealedFromJson(start.sealedCredentials), {
            organisationId: org,
            credentialId: `connection:${connectionId}`,
          })
        : { ok: false as const };
      try {
        if (!opened.ok) throw new Error('unreadable');
        credentials = JSON.parse(opened.key) as Credentials;
      } catch {
        throw new RunStop({
          kind: 'access',
          code: 'credentials-unreadable',
          message: 'credentials-unreadable',
        });
      }

      // BR2.4: no scopes chosen means nothing is read, and the sync succeeds.
      const scopes = start.scopes as Parameters<Connector['listChanges']>[0]['scopes'];
      const chosen = new Set(scopes.map((s) => s.scopeId));
      let cursor = start.cursor;
      const store = objectStore.forOrganisation(org);
      // U12 BR5.7: a push's pending changes go first, as a page that leaves the cursor alone.
      let pushed: ChangePage | null = start.pushChanges?.length
        ? { changes: start.pushChanges, nextCursor: null, hasMore: true }
        : null;
      while (scopes.length > 0) {
        const page =
          pushed ??
          (await runCall(callOpts('listChanges'), (ctx) =>
            connector.listChanges({ credentials, scopes, cursor, pageSize: limits.pageSize }, ctx),
          ));
        pushed = null;
        type Ready = {
          externalId: string;
          scopeId: string;
          doc: ReturnType<typeof checkDocument> & { ok: true };
          hash: NonNullable<ReturnType<typeof hashText>>;
        };
        const ready: Ready[] = [];
        const deletions: string[] = [];
        for (const change of page.changes) {
          if (change.scopeId !== undefined && !chosen.has(change.scopeId)) continue;
          counts.seen += 1;
          if (change.type === 'delete') {
            deletions.push(change.externalId);
            continue;
          }
          counts.fetched += 1;
          let fetchedDoc: unknown;
          try {
            fetchedDoc = await runCall(callOpts('fetchDocument'), (ctx) =>
              connector.fetchDocument({ credentials, externalId: change.externalId }, ctx),
            );
          } catch (error) {
            if (error instanceof ConnectorError && error.code === 'auth-expired') throw error;
            skip(skipCode(error));
            continue;
          }
          const checked = checkDocument(fetchedDoc);
          if (!checked.ok) {
            skip('contract-violation');
            continue;
          }
          if (checked.doc.raw && checked.doc.raw.byteLength > MAX_RAW_BYTES) {
            skip('too-large');
            continue;
          }
          let text = checked.doc.text;
          if (text === undefined) {
            // U11 BR4.1, NFR6.8: raw-only bytes are extracted as an upload is.
            const extracted = await extractText(checked.doc.raw ?? new Uint8Array(), d.extract);
            if (!extracted.ok) {
              skip('unreadable');
              continue;
            }
            text = extracted.text;
          }
          const hash = hashText(text);
          if (!hash) {
            skip('empty');
            continue;
          }
          ready.push({
            externalId: change.externalId,
            scopeId: change.scopeId,
            doc: checked,
            hash,
          });
        }

        if (ready.length + deletions.length > 0) {
          const plan = await d.api.pageCheck(org, runId, {
            entries: [
              ...deletions.map((externalId) => ({ externalId, deleted: true as const })),
              ...ready.map((r) => ({
                externalId: r.externalId,
                contentHash: r.hash.hash,
                hasRaw: r.doc.doc.raw !== undefined,
              })),
            ],
          });
          const byId = new Map(ready.map((r) => [r.externalId, r]));
          const entries: PageCommitBody['entries'] = [];
          for (const p of plan.entries) {
            if (p.action === 'delete') {
              entries.push({ externalId: p.externalId, action: 'delete' });
              continue;
            }
            const r = byId.get(p.externalId);
            if (!r) continue;
            const doc = r.doc.doc;
            const metadata = {
              kind: doc.kind,
              title: (doc.title.trim() || r.externalId).slice(0, 500),
              url: doc.url ?? null,
              author: doc.author ?? null,
              sourceTimestamp: new Date(doc.sourceTimestamp).toISOString(),
            };
            if (p.action === 'unchanged') {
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
              if (p.rawKey && doc.raw)
                await store.put(p.rawKey, Buffer.from(doc.raw), {
                  ...(doc.mediaType ? { contentType: doc.mediaType } : {}),
                });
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
              rawKey: p.rawKey && doc.raw ? p.rawKey : null,
              excerptIndex: r.hash.index,
              textLength: r.hash.length,
              mediaType: doc.mediaType ?? null,
              byteSize: doc.raw ? doc.raw.byteLength : null,
            });
          }
          const committed = await d.api.pageCommit(org, runId, {
            entries,
            nextCursor: page.nextCursor,
          });
          counts.changed += committed.changed;
          if (m) {
            const kind = { kind: start.kindId };
            m.documentsChanged.inc(kind, committed.changed);
            m.contentChangedPublished.inc(kind, committed.changed);
            const now = Date.now();
            for (const e of entries)
              if (e.action === 'store')
                m.saveToJob.observe(
                  kind,
                  Math.max(0, (now - Date.parse(e.metadata.sourceTimestamp)) / 1000),
                );
          }
        } else if (page.nextCursor !== null) {
          await d.api.pageCommit(org, runId, { entries: [], nextCursor: page.nextCursor });
        }
        if (page.nextCursor !== null) cursor = page.nextCursor;
        if (!page.hasMore) break;
        // NFR4.2: bounded runs; api queues the continuation from the saved cursor.
        if (counts.seen >= limits.maxDocuments || performance.now() - started >= limits.maxRunMs) {
          more = true;
          break;
        }
      }
    } catch (error) {
      failure = error instanceof RunStop ? error.failure : classify(error);
    }

    const body: FinishBody = {
      documentsSeen: counts.seen,
      documentsFetched: counts.fetched,
      documentsChanged: counts.changed,
      documentsSkipped: counts.skipped,
      skippedCodes,
      failure,
      continue: more && !failure,
      storageErrors: counts.storageErrors,
      durationMs: Math.round(performance.now() - started),
      ...(start.pushChangesUpTo ? { pushChangesUpTo: start.pushChangesUpTo } : {}),
    };
    if (m) {
      const kind = { kind: start.kindId };
      for (const [code, n] of Object.entries(skippedCodes))
        m.documentsSkipped.inc({ ...kind, code }, n);
      m.syncDuration.observe(kind, (performance.now() - started) / 1000);
    }
    try {
      const answer = await d.api.finish(org, runId, body);
      m?.syncs.inc({ kind: start.kindId, trigger, outcome: answer.outcome });
    } catch {
      // api unreachable: the run's claim lapses after 10 minutes and the next check runs again.
      log('job.failed', {
        organisationId: org,
        connectionId,
        syncRunId: runId,
        code: 'finish-failed',
      });
    }
  };
}
