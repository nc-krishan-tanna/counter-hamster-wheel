/**
 * Uploads' rows and results (W8; BR5.3 to BR5.5, BR6.1; NFR10.3): the source document on the
 * organisation's upload connection with its `upload.process` job, the status read, the worker's
 * task, and the worker's result. Streaming and type checks are in `upload-routes.ts`.
 */
import { createHash } from 'node:crypto';
import type { OrgTransaction } from '../db/with-organisation.ts';
import { ProblemError } from '../domain/errors.ts';
import { readContentPolicy } from '../settings/index.ts';
import type { IngestionCore } from './core.ts';
import { objectKeys } from './object-store.ts';
import * as repo from './repo.ts';
import { DISCARD_TEXT_DAYS, publishChanged } from './sync-service.ts';
import type { UploadResultBody, UploadTaskAnswer } from './wire.ts';

export const UPLOAD_PROCESS = 'upload.process';

/**
 * The id is fixed before the body is read (plan, Upload text key), from the organisation, the
 * caller and their `Idempotency-Key`, so a repeat finds the first upload (BR5.4) and the key
 * stays scoped to the caller and the organisation (C1).
 */
export function uploadIdFor(organisationId: string, callerId: string, idempotencyKey: string) {
  const h = createHash('sha256')
    .update(`upload\0${organisationId}\0${callerId}\0${idempotencyKey}`)
    .digest();
  h.writeUInt8((h.readUInt8(6) & 0x0f) | 0x50, 6); // version 5 style: name-based
  h.writeUInt8((h.readUInt8(8) & 0x3f) | 0x80, 8); // RFC 4122 variant
  const x = h.subarray(0, 16).toString('hex');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}

export interface UploadStatus {
  sourceDocumentId: string;
  status: string;
  unreadableReason: string | null;
  title: string;
  byteSize: number | null;
  uploadedAt: string;
}

const statusOf = (u: repo.UploadRow): UploadStatus => ({
  sourceDocumentId: u.sourceDocumentId,
  status: u.status,
  unreadableReason: u.unreadableReason,
  title: u.title,
  byteSize: u.byteSize,
  uploadedAt: u.uploadedAt.toISOString(),
});

export function createUploadService(c: IngestionCore) {
  return {
    /** The first upload under this id, if any (idempotent repeat). */
    existing: (organisationId: string, sourceDocumentId: string) =>
      c.inOrg(organisationId, async (trx) => {
        const u = await repo.getUpload(trx, sourceDocumentId);
        return u && statusOf(u);
      }),

    /** W8 step 3: the row and its job in one transaction, after the object is written. */
    create: (
      organisationId: string,
      u: {
        sourceDocumentId: string;
        title: string;
        mediaType: string;
        byteSize: number;
        uploadedBy: string;
      },
    ) =>
      c.inOrg(organisationId, async (trx) => {
        const first = await repo.getUpload(trx, u.sourceDocumentId);
        if (first) return statusOf(first);
        const connectionId = await repo.uploadConnectionId(trx);
        if (!connectionId) throw new ProblemError('internal');
        await repo.insertUpload(trx, {
          ...u,
          connectionId,
          objectKey: objectKeys.upload(organisationId, u.sourceDocumentId),
          at: c.now(),
        });
        await c.queue.enqueue(trx, UPLOAD_PROCESS, { sourceDocumentId: u.sourceDocumentId });
        const created = await repo.getUpload(trx, u.sourceDocumentId);
        if (!created) throw new ProblemError('internal');
        return statusOf(created);
      }),

    /** BR5.5: the uploader and Admins; 404 for everyone else, so ids cannot be probed. */
    status: (
      principal: { organisationId: string; id: string; role: string },
      sourceDocumentId: string,
    ) =>
      c.inOrg(principal.organisationId, async (trx) => {
        const u = await repo.getUpload(trx, sourceDocumentId);
        if (!u || (principal.role !== 'Admin' && u.uploadedBy !== principal.id))
          throw new ProblemError('not-found');
        return statusOf(u);
      }),

    /** The worker's task: the file and text keys while the upload is still processing. */
    task: (organisationId: string, sourceDocumentId: string) =>
      c.inOrg<UploadTaskAnswer>(organisationId, async (trx) => {
        const u = await repo.getUpload(trx, sourceDocumentId);
        if (!u || u.status !== 'processing' || !u.uploadObjectRef) return { action: 'skip' };
        return {
          action: 'run',
          objectKey: u.uploadObjectRef,
          textKey: objectKeys.text(organisationId, sourceDocumentId, 1),
          mediaType: u.mediaType ?? 'application/octet-stream',
        };
      }),

    /** W8 step 4 (BR5.3, BR5.4, BR6.1): readable, unreadable, or a storage error to count. */
    async result(organisationId: string, sourceDocumentId: string, body: UploadResultBody) {
      if (body.outcome === 'storage-error') {
        c.metrics.storageErrors.inc({ operation: 'worker' });
        c.log('storage.error', { organisationId, sourceDocumentId, operation: 'worker' });
        return { status: 'processing' };
      }
      const now = c.now();
      let remove: string | null = null;
      const status = await c.inOrg(organisationId, async (trx: OrgTransaction) => {
        const u = await repo.getUpload(trx, sourceDocumentId);
        if (!u) throw new ProblemError('not-found');
        if (u.status !== 'processing') return u.status;
        if (body.outcome === 'unreadable') {
          await repo.markUnreadable(trx, sourceDocumentId, body.reason);
          remove = u.uploadObjectRef;
          if (u.uploadedBy)
            await c.notify.notify(
              trx,
              u.uploadedBy,
              'upload-unreadable',
              `source-document:${sourceDocumentId}`,
            );
          c.log('upload.processed', { organisationId, sourceDocumentId, outcome: body.reason });
          return 'unreadable';
        }
        if (body.textKey !== objectKeys.text(organisationId, sourceDocumentId, 1))
          throw new ProblemError('validation-failed', [
            { field: 'textKey', message: 'Not the key this upload was given.' },
          ]);
        const discard =
          (await readContentPolicy(trx)).sensitiveContentPolicy === 'discard-raw-keep-excerpt';
        const { changed } = await repo.commitPage(trx, {
          connectionId: u.connectionId,
          entries: [
            {
              externalId: sourceDocumentId,
              sourceDocumentId,
              scopeId: null,
              metadata: {
                kind: u.kind,
                title: u.title,
                url: null,
                author: null,
                sourceTimestamp: u.uploadedAt,
              },
              change: {
                type: 'store',
                contentHash: body.contentHash,
                textRef: body.textKey,
                // BR6.1: under keep the file is version 1's raw content; under discard it goes.
                rawRef: discard ? null : u.uploadObjectRef,
                excerptIndex: body.excerptIndex,
                textLength: body.textLength,
                textExpiresAt: discard
                  ? new Date(now.getTime() + DISCARD_TEXT_DAYS * 86_400_000)
                  : null,
              },
            },
          ],
        });
        if (discard) {
          await repo.clearUploadRef(trx, sourceDocumentId);
          remove = u.uploadObjectRef;
        }
        await publishChanged(c, trx, u.connectionId, changed, {
          trigger: 'upload',
          backfill: false,
        });
        c.log('upload.processed', { organisationId, sourceDocumentId, outcome: 'active' });
        return 'active';
      });
      if (remove)
        // A failure leaves an unreferenced object for the orphan clean-up.
        await c.store
          .forOrganisation(organisationId)
          .delete(remove)
          .catch(() =>
            c.log('storage.error', { organisationId, sourceDocumentId, operation: 'delete' }),
          );
      return { status };
    },
  };
}

export type UploadService = ReturnType<typeof createUploadService>;
