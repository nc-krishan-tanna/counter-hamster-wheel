/**
 * The sync's api side (W4; BR3.4 to BR3.9, BR4.1 to BR4.3, BR6.1): the run guard, the run start,
 * page check, page commit and finish. The worker drives a sync through these over the internal
 * routes; every U8 row is written here, never by the worker (BR7.4).
 */
import { randomUUID } from 'node:crypto';
import type { Change } from '@ce/connectors/contract';
import type { SyncTrigger } from '@ce/db/schema';
import type { OrgTransaction } from '../db/with-organisation.ts';
import { ProblemError } from '../domain/errors.ts';
import { readContentPolicy } from '../settings/index.ts';
import { breakerOpen, recordPassingFailure } from './breaker.ts';
import type { IngestionCore } from './core.ts';
import * as exportsRepo from './export-repo.ts';
import { createExportService } from './export-service.ts';
import { applyRunResult } from './health.ts';
import { objectKeys } from './object-store.ts';
import * as repo from './repo.ts';
import type {
  FinishAnswer,
  FinishBody,
  PageCheckAnswer,
  PageCheckBody,
  PageCommitBody,
  StartAnswer,
} from './wire.ts';
import { backfillPriority, CONTENT_BACKFILL, CONTENT_CHANGED } from '../jobs/content-queues.ts';

/** BR6.1: text is kept under discard until extraction releases it, at most 7 days. */
export const DISCARD_TEXT_DAYS = 7;
/** BR4.1 follow-up: the all-skipped rule needs at least this many fetched documents. */
export const ALL_SKIPPED_MIN = 3;

export const CONNECTION_SYNC = 'connection.sync';
export { backfillPriority, CONTENT_BACKFILL, CONTENT_CHANGED };

/** What started the content a `content.changed` or `content.backfill` job carries (U9, C3). */
export type ContentTrigger = SyncTrigger | 'upload';

/**
 * BR3.6: one job per new version, keyed `sourceDocumentId:contentHash` (C3). U9: a first sync's
 * versions go to `content.backfill` at their `backfillPriority`; the rest to `content.changed`;
 * both payloads carry the trigger.
 */
export async function publishChanged(
  c: Pick<IngestionCore, 'queue'>,
  trx: OrgTransaction,
  connectionId: string,
  changed: readonly repo.ChangedVersion[],
  o: { trigger: ContentTrigger; backfill: boolean },
) {
  for (const v of changed)
    await c.queue.enqueue(
      trx,
      o.backfill ? CONTENT_BACKFILL : CONTENT_CHANGED,
      {
        sourceDocumentId: v.sourceDocumentId,
        connectionId,
        contentHash: v.contentHash,
        changedAt: v.changedAt.toISOString(),
        trigger: o.trigger,
      },
      {
        idempotencyKey: `${v.sourceDocumentId}:${v.contentHash}`,
        ...(o.backfill ? { priority: backfillPriority(v.changedAt) } : {}),
      },
    );
}

/**
 * U9 (performance requirements NFR1.5): a first sync is backfill, and so is its continuation;
 * everything else is everyday content.
 */
async function isBackfill(
  trx: OrgTransaction,
  run: { syncRunId: string; connectionId: string; trigger: SyncTrigger; startedAt: Date },
) {
  if (run.trigger === 'first-run') return true;
  if (run.trigger !== 'continuation') return false;
  const origin = await trx
    .selectFrom('sync_runs')
    .select('trigger')
    .where('connection_id', '=', run.connectionId)
    .where('trigger', '<>', 'continuation')
    .where('sync_run_id', '<>', run.syncRunId)
    .where('started_at', '<=', run.startedAt)
    .orderBy('started_at', 'desc')
    .limit(1)
    .executeTakeFirst();
  return origin?.trigger === 'first-run';
}

export function createSyncService(c: IngestionCore) {
  /** Scalability design: flips `sync_pending` once; only that call enqueues the job. */
  async function queueSyncIn(trx: OrgTransaction, connectionId: string, trigger: SyncTrigger) {
    if (!(await repo.requestSync(trx, connectionId, trigger))) return null;
    return c.queue.enqueue(trx, CONNECTION_SYNC, { connectionId, trigger });
  }
  const requestSyncIn = async (trx: OrgTransaction, connectionId: string, trigger: SyncTrigger) =>
    (await queueSyncIn(trx, connectionId, trigger)) !== null;

  async function runOf(trx: OrgTransaction, syncRunId: string) {
    const run = await repo.getSyncRun(trx, syncRunId);
    if (!run) throw new ProblemError('not-found');
    return run;
  }

  const exportsService = createExportService(c);

  /**
   * U13 BR6.4: an export run's finish records the run, releases the claim and moves its import
   * to done or failed with the counts and problems, deleting the zip. Connection health, the
   * breaker and continuation are left alone. Undefined for a run that is not an export run.
   */
  async function finishExport(
    organisationId: string,
    syncRunId: string,
    body: FinishBody,
    outcome: 'ok' | 'partial' | 'failed',
  ): Promise<FinishAnswer | undefined> {
    const r = await c.inOrg(organisationId, async (trx) => {
      const run = await runOf(trx, syncRunId);
      if (run.trigger !== 'export') return undefined;
      const conn = await repo.getConnection(trx, run.connectionId);
      const health = conn?.health ?? 'ok';
      if (run.finishedAt) return { answer: { outcome, health }, objectKey: null };
      await repo.finishSyncRun(trx, syncRunId, {
        outcome,
        seen: body.documentsSeen,
        changed: body.documentsChanged,
        skipped: body.documentsSkipped,
        errorCode: body.failure?.code ?? null,
      });
      await repo.releaseRun(trx, run.connectionId);
      const imp = await exportsRepo.importOfRun(trx, syncRunId);
      if (!imp) return { answer: { outcome, health }, objectKey: null };
      const to: 'failed' | 'done' = body.failure ? 'failed' : 'done';
      const moved = await exportsService.finishIn(trx, imp.id, ['importing'], to, {
        ...(body.exportImport
          ? {
              counts: body.exportImport.counts,
              problems: body.exportImport.problems,
              moreProblems: body.exportImport.moreProblems,
            }
          : {}),
        ...(body.failure ? { refusedReason: body.failure.message } : {}),
      });
      return {
        answer: { outcome, health, ...(moved.moved ? { exportStatus: to } : {}) },
        objectKey: moved.objectKey,
      };
    });
    if (!r) return undefined;
    await exportsService.deleteZip(organisationId, r.objectKey);
    return r.answer;
  }

  return {
    requestSyncIn,
    /** As `requestSyncIn`, answering the queued job's id (or null when one was already queued). */
    queueSyncIn,

    requestSync: (organisationId: string, connectionId: string, trigger: SyncTrigger) =>
      c.inOrg(organisationId, (trx) => requestSyncIn(trx, connectionId, trigger)),

    /** W4 step 1: `skip`, `busy`, or the run with what the worker needs to do it. */
    async start(
      organisationId: string,
      connectionId: string,
      trigger: SyncTrigger,
      exportImportId?: string,
    ): Promise<StartAnswer> {
      const now = c.now();
      const answer = await c.inOrg<StartAnswer>(organisationId, async (trx) => {
        const conn = await repo.getConnection(trx, connectionId);
        if (!conn || conn.state === 'removed') return { action: 'skip', reason: 'removed' };
        if (conn.state !== 'active') return { action: 'skip', reason: 'disabled' };
        if (conn.builtIn) return { action: 'skip', reason: 'built-in' };
        // U13 BR6.4: an export run is for one import of this connection that is importing.
        if (trigger === 'export') {
          const imp = exportImportId && (await exportsRepo.getImport(trx, exportImportId));
          if (!imp || imp.connectionId !== connectionId || imp.status !== 'importing')
            return { action: 'skip', reason: 'import-not-open' };
        }
        // Reliability design: Sync now ignores the breaker so an Admin can still try. U13
        // NFR10.12: an export run calls no provider, so the breaker never stops it.
        if (
          trigger !== 'sync-now' &&
          trigger !== 'export' &&
          (await breakerOpen(trx, conn.kindId, now))
        )
          return { action: 'skip', reason: 'provider-unavailable' };
        if (!(await repo.claimRun(trx, connectionId, now))) return { action: 'busy' };
        const syncRunId = await repo.insertSyncRun(trx, connectionId, trigger);
        if (trigger === 'export' && exportImportId)
          await exportsRepo.linkRun(trx, exportImportId, syncRunId);
        // U12 BR5.7: rows received after this claim wait for the next run, already requested.
        const pending =
          trigger === 'export' ? [] : await repo.readPushChanges(trx, connectionId, now);
        return {
          action: 'run',
          syncRunId,
          kindId: conn.kindId,
          scopes: conn.scopes,
          cursor: conn.cursor,
          sealedCredentials: conn.sealedCredentials,
          ...(pending.length > 0
            ? {
                // The intake saves only changes in chosen scopes, so an upsert always has one.
                pushChanges: pending.flatMap(({ type, externalId, scopeId }): Change[] =>
                  type === 'delete'
                    ? [{ type, externalId, ...(scopeId ? { scopeId } : {}) }]
                    : scopeId
                      ? [{ type, externalId, scopeId }]
                      : [],
                ),
                pushChangesUpTo: now.toISOString(),
              }
            : {}),
        };
      });
      if (answer.action === 'run')
        c.log('sync.started', {
          organisationId,
          connectionId,
          syncRunId: answer.syncRunId,
          kindId: answer.kindId,
          trigger,
        });
      return answer;
    },

    /** W4 step 4: unchanged or store, with the object keys; a raw key only under keep (BR6.1). */
    async pageCheck(
      organisationId: string,
      syncRunId: string,
      body: PageCheckBody,
    ): Promise<PageCheckAnswer> {
      return c.inOrg(organisationId, async (trx) => {
        const run = await runOf(trx, syncRunId);
        if (run.finishedAt) throw new ProblemError('conflict');
        const keep =
          (await readContentPolicy(trx)).sensitiveContentPolicy === 'keep-raw-admin-only';
        const known = await repo.checkPage(
          trx,
          run.connectionId,
          body.entries.filter((e) => !('deleted' in e)).map((e) => e.externalId),
        );
        return {
          entries: body.entries.map((e) => {
            if ('deleted' in e) return { externalId: e.externalId, action: 'delete' as const };
            const doc = known.get(e.externalId);
            if (doc && doc.currentContentHash === e.contentHash)
              return {
                externalId: e.externalId,
                action: 'unchanged' as const,
                sourceDocumentId: doc.sourceDocumentId,
              };
            const id = doc?.sourceDocumentId ?? randomUUID();
            const version = (doc?.currentVersion ?? 0) + 1;
            return {
              externalId: e.externalId,
              action: 'store' as const,
              sourceDocumentId: id,
              textKey: objectKeys.text(organisationId, id, version),
              rawKey: keep && e.hasRaw ? objectKeys.raw(organisationId, id, version) : null,
            };
          }),
        };
      });
    },

    /**
     * W4 step 6 (BR3.5, BR3.6, BR6.1): documents, versions, `content.changed` jobs and the cursor
     * in one transaction. The policy is read again: if it became discard since the check, raw
     * references are dropped and their objects deleted after the commit.
     */
    async pageCommit(organisationId: string, syncRunId: string, body: PageCommitBody) {
      const now = c.now();
      const dropped: string[] = [];
      const result = await c.inOrg(organisationId, async (trx) => {
        const run = await runOf(trx, syncRunId);
        if (run.finishedAt) throw new ProblemError('conflict');
        // U13 NFR10.12: every committed page of an export run renews its claim.
        if (run.trigger === 'export') await repo.renewRun(trx, run.connectionId, now);
        const discard =
          (await readContentPolicy(trx)).sensitiveContentPolicy === 'discard-raw-keep-excerpt';
        const expires = discard ? new Date(now.getTime() + DISCARD_TEXT_DAYS * 86_400_000) : null;
        const entries: repo.PageEntry[] = body.entries.map((e) => {
          if (e.action === 'delete')
            return {
              externalId: e.externalId,
              sourceDocumentId: randomUUID(),
              scopeId: null,
              metadata: {
                kind: 'document',
                title: e.externalId,
                url: null,
                author: null,
                sourceTimestamp: now,
              },
              change: { type: 'delete' },
            };
          const metadata = { ...e.metadata, sourceTimestamp: new Date(e.metadata.sourceTimestamp) };
          if (e.action === 'unchanged')
            return {
              externalId: e.externalId,
              sourceDocumentId: e.sourceDocumentId,
              scopeId: e.scopeId,
              metadata,
              change: { type: 'unchanged' },
            };
          // Security design: a key from the worker must be this document's, in this organisation.
          const prefix = `${organisationId}/docs/${e.sourceDocumentId}/`;
          if (!e.textKey.startsWith(prefix) || (e.rawKey && !e.rawKey.startsWith(prefix)))
            throw new ProblemError('validation-failed', [
              { field: 'entries', message: 'An object key is not this document’s.' },
            ]);
          if (discard && e.rawKey) dropped.push(e.rawKey);
          return {
            externalId: e.externalId,
            sourceDocumentId: e.sourceDocumentId,
            scopeId: e.scopeId,
            metadata,
            change: {
              type: 'store',
              contentHash: e.contentHash,
              textRef: e.textKey,
              rawRef: discard ? null : e.rawKey,
              excerptIndex: e.excerptIndex,
              textLength: e.textLength,
              textExpiresAt: expires,
              mediaType: e.mediaType,
              byteSize: e.byteSize,
            },
          };
        });
        const { changed } = await repo.commitPage(trx, {
          connectionId: run.connectionId,
          entries,
          ...(body.nextCursor !== null ? { nextCursor: body.nextCursor } : {}),
        });
        await publishChanged(c, trx, run.connectionId, changed, {
          trigger: run.trigger,
          backfill: await isBackfill(trx, run),
        });
        return { changed: changed.length };
      });
      if (dropped.length > 0)
        // A failure here leaves orphans for the orphan clean-up; the commit already holds no raw.
        await c.store
          .forOrganisation(organisationId)
          .deleteMany(dropped)
          .catch(() => c.log('storage.error', { organisationId, syncRunId, operation: 'delete' }));
      return result;
    },

    /** U13 NFR10.12: extends an unfinished run's claim by 10 minutes; 409 when it is lost. */
    async renew(organisationId: string, syncRunId: string) {
      return c.inOrg(organisationId, async (trx) => {
        const run = await runOf(trx, syncRunId);
        if (run.finishedAt || !(await repo.renewRun(trx, run.connectionId, c.now())))
          throw new ProblemError('conflict');
        return { renewed: true };
      });
    },

    /** W4 step 8: outcome, BR4.1 health, BR4.3 notices, next check, breaker, continuation. */
    async finish(
      organisationId: string,
      syncRunId: string,
      body: FinishBody,
    ): Promise<FinishAnswer> {
      const now = c.now();
      const fetched = body.documentsFetched;
      const skipped = body.documentsSkipped;
      const failure =
        body.failure ??
        (fetched >= ALL_SKIPPED_MIN && skipped === fetched
          ? {
              kind: 'passing' as const,
              code: 'all-documents-skipped',
              message: 'Every fetched document was skipped.',
            }
          : null);
      const outcome = failure ? 'failed' : skipped > 0 || body.continue ? 'partial' : 'ok';
      const exported = await finishExport(organisationId, syncRunId, body, outcome);
      if (exported) return exported;
      const done = await c.inOrg(organisationId, async (trx) => {
        const run = await runOf(trx, syncRunId);
        const conn = await repo.getConnection(trx, run.connectionId);
        if (run.finishedAt || !conn)
          return { kindId: conn?.kindId, health: conn?.health ?? 'ok', already: true };
        await repo.finishSyncRun(trx, syncRunId, {
          outcome,
          seen: body.documentsSeen,
          changed: body.documentsChanged,
          skipped,
          errorCode: failure?.code ?? null,
        });
        await repo.releaseRun(trx, run.connectionId);
        // U12 BR5.7: applied rows go only on success; a failed run leaves them for the next.
        if (!failure && body.pushChangesUpTo)
          await repo.clearPushChanges(trx, run.connectionId, new Date(body.pushChangesUpTo));
        const change = await applyRunResult(
          trx,
          { notify: c.notify, now },
          run.connectionId,
          failure
            ? {
                ok: false,
                failureKind: failure.kind,
                code: failure.code,
                message: failure.message,
                ...('retryAfterSeconds' in failure && failure.retryAfterSeconds !== undefined
                  ? { retryAfterSeconds: failure.retryAfterSeconds }
                  : {}),
              }
            : { ok: true },
        );
        if (!failure && body.continue && conn.state === 'active')
          await requestSyncIn(trx, run.connectionId, 'continuation');
        return { kindId: conn.kindId, health: change?.to ?? conn.health, already: false };
      });
      if (!done.already) {
        if (
          failure?.kind === 'passing' &&
          done.kindId &&
          (await recordPassingFailure(c.db, done.kindId, now))
        ) {
          c.metrics.breakerOpened(done.kindId);
          c.log('breaker.opened', { kindId: done.kindId });
        }
        // Monitoring design: the worker's storage errors count in api, so its alert sees them.
        if (body.storageErrors)
          c.metrics.storageErrors.inc({ operation: 'worker' }, body.storageErrors);
        c.log('sync.finished', {
          organisationId,
          syncRunId,
          kindId: done.kindId,
          outcome,
          ...(failure ? { code: failure.code } : {}),
          documentsSeen: body.documentsSeen,
          documentsChanged: body.documentsChanged,
          documentsSkipped: skipped,
          ...(body.durationMs !== undefined ? { durationMs: body.durationMs } : {}),
        });
      }
      return { outcome, health: done.health };
    },
  };
}

export type SyncService = ReturnType<typeof createSyncService>;
