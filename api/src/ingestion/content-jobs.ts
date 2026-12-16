/**
 * The four `source.*` jobs on api's job runner (W10; BR2.7, BR6.1, BR6.3, BR6.4; NFR10.6, NFR10.7).
 * Each deletes objects first, then nulls their references, in batches of 200, so a crash leaves
 * at worst references to objects already gone, which the next run deletes again harmlessly (a
 * missing object counts as deleted). Every job is idempotent; the runner retries it per C3.
 */
import { sql } from 'kysely';
import type { OrgTransaction } from '../db/with-organisation.ts';
import type { Job } from '../jobs/job-queue.ts';
import type { JobHandler } from '../jobs/runner.ts';
import { readContentPolicy } from '../settings/index.ts';
import type { IngestionCore } from './core.ts';
import type { ExportService } from './export-service.ts';
import { REMOVE_CONTENT, type PushService } from './push-service.ts';
import { removeConnectionSightings } from '../extraction/index.ts';
import * as repo from './repo.ts';
import { DISCARD_TEXT_DAYS } from './sync-service.ts';

export const PURGE_RAW = 'source.purge-raw';
export const RETENTION = 'source.retention';
export const ORPHAN_CLEANUP = 'source.orphan-cleanup';
export { REMOVE_CONTENT };

const DAY = 86_400_000;
/** Entities: sync runs are kept 30 days. */
const SYNC_RUN_DAYS = 30;
/** W10: an unreferenced object younger than this may belong to a commit still on its way. */
const ORPHAN_AGE_MS = DAY;

/** One version's objects to delete now (null: keep that one). */
interface Doomed {
  sourceDocumentId: string;
  versionNumber: number;
  textRef: string | null;
  rawRef: string | null;
}

/** BR6.3: queues `source.purge-raw` in the settings change's own transaction (W11). */
export async function purgeRawContent(
  queue: Pick<IngestionCore['queue'], 'enqueue'>,
  trx: OrgTransaction,
) {
  await queue.enqueue(trx, PURGE_RAW, {});
}

const versions = (trx: OrgTransaction) =>
  trx
    .selectFrom('source_document_versions as v')
    .select(['v.source_document_id as sourceDocumentId', 'v.version_number as versionNumber']);

export function createContentJobs(
  c: IngestionCore,
  push: Pick<PushService, 'requestPushSetupIn'>,
  exportsService: Pick<ExportService, 'cleanUp' | 'openObjectKeys'>,
) {
  /**
   * Deletes what `pick` selects, batch after batch: objects, then references. An upload's file
   * that was also its raw content loses its upload reference with it.
   */
  async function sweep(
    organisationId: string,
    job: Job,
    pick: (trx: OrgTransaction) => Promise<Doomed[]>,
  ) {
    const store = c.store.forOrganisation(organisationId);
    let total = 0;
    for (;;) {
      const batch = await c.inOrg(organisationId, pick);
      if (batch.length === 0) break;
      const texts = batch.filter((d) => d.textRef);
      const raws = batch.filter((d) => d.rawRef);
      const rawKeys = raws.map((d) => d.rawRef as string);
      c.metrics.objectsDeleted.inc(
        { job: job.type },
        await store.deleteMany([...texts.map((d) => d.textRef as string), ...rawKeys]),
      );
      await c.inOrg(organisationId, async (trx) => {
        await repo.clearRefs(trx, texts, { text: true });
        await repo.clearRefs(trx, raws, { raw: true });
        if (rawKeys.length > 0)
          await trx
            .updateTable('source_documents')
            .set({ upload_object_ref: null })
            .where('upload_object_ref', 'in', rawKeys)
            .execute();
      });
      total += batch.length;
      if (batch.length < repo.BATCH) break;
    }
    if (total > 0)
      c.log('removal.batch', {
        organisationId,
        jobId: job.jobId,
        operation: job.type,
        count: total,
      });
  }

  /** W10 `source.remove-content` (BR2.7): unsubscribe first, then delete everything stored. */
  async function removeContent(job: Job) {
    const connectionId = String((job.payload as { connectionId?: unknown }).connectionId ?? '');
    const org = job.organisationId;
    const next = await c.inOrg(org, async (trx) => {
      const conn = await repo.getConnection(trx, connectionId);
      if (!conn || conn.state !== 'removed') return 'nothing';
      const sub = await repo.getPushSubscription(trx, connectionId);
      if (conn.sealedCredentials || sub) {
        // Removal order: the worker unsubscribes with the credentials still present; its
        // report (`removed`) drops them and queues this job again.
        await push.requestPushSetupIn(trx, connectionId, true);
        return 'unsubscribing';
      }
      return 'delete';
    });
    if (next !== 'delete') return;
    // U9 BR7.3: the connection's sightings and read passages go, and strength drops with them.
    await c.inOrg(org, (trx) => removeConnectionSightings(trx, connectionId));
    await sweep(org, job, (trx) =>
      versions(trx)
        .innerJoin('source_documents as d', 'd.source_document_id', 'v.source_document_id')
        .select(['v.text_ref as textRef', 'v.raw_content_ref as rawRef'])
        .where('d.connection_id', '=', connectionId)
        .where((eb) =>
          eb.or([eb('v.text_ref', 'is not', null), eb('v.raw_content_ref', 'is not', null)]),
        )
        .limit(repo.BATCH)
        .execute(),
    );
  }

  /**
   * W10 `source.purge-raw` (BR6.3): raw content, and text released or older than 7 days. U9
   * BR2.2: text a waiting or reading extraction run still needs is kept, however old.
   */
  async function purgeRaw(job: Job) {
    const cutoff = new Date(c.now().getTime() - DISCARD_TEXT_DAYS * DAY);
    const textDue = sql<boolean>`((v.released_at IS NOT NULL OR v.stored_at < ${cutoff}) AND ${repo.notHeldByExtraction('v')})`;
    await sweep(job.organisationId, job, (trx) =>
      versions(trx)
        .select([
          sql<string | null>`CASE WHEN ${textDue} THEN v.text_ref END`.as('textRef'),
          'v.raw_content_ref as rawRef',
        ])
        .where((eb) =>
          eb.or([
            eb('v.raw_content_ref', 'is not', null),
            eb.and([eb('v.text_ref', 'is not', null), eb(textDue, '=', true)]),
          ]),
        )
        .limit(repo.BATCH)
        .execute(),
    );
  }

  /** W10 `source.retention` (BR6.4): content older than the period; sync runs over 30 days. */
  async function retention(job: Job) {
    const org = job.organisationId;
    const now = c.now().getTime();
    const days = await c.inOrg(org, async (trx) => {
      await trx
        .deleteFrom('sync_runs')
        .where('started_at', '<', new Date(now - SYNC_RUN_DAYS * DAY))
        .execute();
      return (await readContentPolicy(trx)).rawContentRetentionDays;
    });
    if (!days) return;
    const cutoff = new Date(now - days * DAY);
    await sweep(org, job, (trx) => repo.versionsStoredBefore(trx, cutoff));
  }

  /**
   * W10 `source.orphan-cleanup` (NFR10.2, NFR10.7): deletes objects no row references that are
   * older than a day; a reference whose object is missing is dropped, and its connection's cursor
   * reset for a full listing (synced) or the upload marked damaged and its uploader told.
   */
  async function orphanCleanup(job: Job) {
    const org = job.organisationId;
    // U13 BR5.4: stale and expired imports fail first, so their zips count as orphans below.
    await exportsService.cleanUp(org);
    const store = c.store.forOrganisation(org);
    const objects = await store.list();
    const present = new Set(objects.map((o) => o.key));
    const now = c.now().getTime();
    const orphans = await c.inOrg(org, async (trx) => {
      const refs = await trx
        .selectFrom('source_document_versions as v')
        .innerJoin('source_documents as d', 'd.source_document_id', 'v.source_document_id')
        .select([
          'v.source_document_id as sourceDocumentId',
          'v.version_number as versionNumber',
          'v.text_ref as textRef',
          'v.raw_content_ref as rawRef',
          'd.connection_id as connectionId',
        ])
        .where((eb) =>
          eb.or([eb('v.text_ref', 'is not', null), eb('v.raw_content_ref', 'is not', null)]),
        )
        .execute();
      const uploads = await trx
        .selectFrom('source_documents')
        .select([
          'source_document_id as sourceDocumentId',
          'upload_object_ref as ref',
          'status',
          'uploaded_by as uploadedBy',
        ])
        .where('upload_object_ref', 'is not', null)
        .execute();
      const referenced = new Set<string>();
      const missingText = refs.filter((r) => r.textRef && !present.has(r.textRef));
      const missingRaw = refs.filter((r) => r.rawRef && !present.has(r.rawRef));
      for (const r of refs) {
        if (r.textRef) referenced.add(r.textRef);
        if (r.rawRef) referenced.add(r.rawRef);
      }
      for (const u of uploads) if (u.ref) referenced.add(u.ref);
      // U13 NFR6.12: an export object is kept only while its import is open.
      for (const k of await exportsService.openObjectKeys(trx)) referenced.add(k);
      await repo.clearRefs(trx, missingText, { text: true });
      await repo.clearRefs(trx, missingRaw, { raw: true });
      const refetch = [...new Set([...missingText, ...missingRaw].map((r) => r.connectionId))];
      if (refetch.length > 0)
        await trx
          .updateTable('connections')
          .set({ cursor: null })
          .where('connection_id', 'in', refetch)
          .execute();
      for (const u of uploads.filter((u) => u.ref && !present.has(u.ref))) {
        if (u.status === 'processing') {
          await repo.markUnreadable(trx, u.sourceDocumentId, 'damaged');
          if (u.uploadedBy)
            await c.notify.notify(
              trx,
              u.uploadedBy,
              'upload-unreadable',
              `source-document:${u.sourceDocumentId}`,
            );
        } else await repo.clearUploadRef(trx, u.sourceDocumentId);
      }
      return objects
        .filter((o) => !referenced.has(o.key) && now - o.lastModified.getTime() > ORPHAN_AGE_MS)
        .map((o) => o.key);
    });
    for (let i = 0; i < orphans.length; i += repo.BATCH)
      c.metrics.objectsDeleted.inc(
        { job: job.type },
        await store.deleteMany(orphans.slice(i, i + repo.BATCH)),
      );
    if (orphans.length > 0)
      c.log('removal.batch', {
        organisationId: org,
        jobId: job.jobId,
        operation: job.type,
        count: orphans.length,
      });
  }

  const handlers: Record<string, JobHandler> = {
    [REMOVE_CONTENT]: removeContent,
    [PURGE_RAW]: purgeRaw,
    [RETENTION]: retention,
    [ORPHAN_CLEANUP]: orphanCleanup,
  };
  return handlers as Record<
    typeof REMOVE_CONTENT | typeof PURGE_RAW | typeof RETENTION | typeof ORPHAN_CLEANUP,
    JobHandler
  >;
}
