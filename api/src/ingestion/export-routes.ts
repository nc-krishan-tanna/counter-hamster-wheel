/**
 * U13 export routes (W4; BR2.2, BR5.1, BR5.5; NFR5.36): upload an export to a connection, read
 * its report, choose its projects. The upload streams through `@fastify/multipart` straight to
 * `<org>/exports/<id>.zip`, stopping at the kind's `maxBytes` (413, nothing left behind, the row
 * failed). Roles: a Contributor or above uploads (U2's pipeline answers 403 before a byte is read);
 * the report and the choice answer only the uploader or an Admin, 404 for anyone else.
 */
import { Readable } from 'node:stream';
import multipart from '@fastify/multipart';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ProblemError } from '../domain/errors.ts';
import { EXPORT_REASONS, MAX_CHOSEN, type ExportService } from './export-service.ts';
import type { IngestionCore } from './core.ts';
import { idParam, parseBody, principalOf } from './internal-routes.ts';
import { objectKeys, StorageError } from './object-store.ts';
import { splitHead } from './upload-routes.ts';
import { uploadIdFor } from './upload-service.ts';

const ZIP_SIGNATURE = Buffer.from('PK\x03\x04', 'latin1');

export const chooseProjectsBody = z
  .object({ scopeIds: z.array(z.string().min(1).max(400)).min(1).max(MAX_CHOSEN) })
  .strict();

const refuse = (field: string, message: string) =>
  new ProblemError('validation-failed', [{ field, message }]);

export function registerExportRoutes(
  app: FastifyInstance,
  deps: { core: IngestionCore; exports: ExportService },
) {
  const { core, exports: service } = deps;

  void app.register(async (scope) => {
    // Truncate past the limit instead of throwing: the handler answers 413 and cleans up.
    await scope.register(multipart, { throwFileSizeLimit: false });

    scope.post(
      '/v1/connections/:connectionId/exports',
      { config: { routeClass: 'org-signed-in', action: 'propose' } },
      async (request, reply) => {
        const principal = principalOf(request);
        const org = principal.organisationId;
        const key = request.headers['idempotency-key'];
        if (typeof key !== 'string' || key.length < 1 || key.length > 200)
          throw refuse('Idempotency-Key', 'Send an Idempotency-Key header.');
        const id = uploadIdFor(org, principal.id, `export:${key}`);
        const begun = await service.begin(principal, idParam(request, 'connectionId'), id);
        if ('existing' in begun) return reply.code(202).send(begun.existing);

        const objectKey = objectKeys.export(org, id);
        const store = core.store.forOrganisation(org);
        let gaveUp = false;
        const giveUp = async (reason: string) => {
          if (gaveUp) return;
          gaveUp = true;
          await store
            .delete(objectKey)
            .catch(() => core.log('storage.error', { organisationId: org, operation: 'delete' }));
          await service.fail(org, id, reason);
        };
        try {
          if (!request.isMultipart()) throw refuse('file', 'Send the file as multipart form data.');
          const file = await request.file({
            limits: { fileSize: begun.maxBytes, files: 1, fields: 0, parts: 1 },
          });
          if (!file) throw refuse('file', 'Send one file.');
          const { head, rest } = await splitHead(file.file, ZIP_SIGNATURE.length);
          if (!head.subarray(0, ZIP_SIGNATURE.length).equals(ZIP_SIGNATURE)) {
            await giveUp(EXPORT_REASONS.notZip);
            throw refuse('file', 'Upload the .zip file of your ChatGPT data export.');
          }
          let size = 0;
          const counted = Readable.from(
            (async function* () {
              for await (const chunk of rest()) {
                size += chunk.length;
                yield chunk;
              }
            })(),
          );
          await store.putStream(objectKey, counted, { contentType: 'application/zip' });
          if (file.file.truncated) {
            await giveUp(EXPORT_REASONS.tooLarge);
            throw new ProblemError('payload-too-large', [
              { field: 'file', message: 'The file is larger than this connection accepts.' },
            ]);
          }
          await service.stored(org, id, objectKey, size);
        } catch (error) {
          // Whatever stopped the upload, no object and no open row are left behind.
          await giveUp(EXPORT_REASONS.uploadBroken);
          if (error instanceof StorageError) throw new ProblemError('dependency-unavailable');
          throw error;
        }
        return reply.code(202).send({ exportImportId: id, status: 'scanning' });
      },
    );
  });

  const read = { config: { routeClass: 'org-signed-in' as const, action: 'read' as const } };
  app.get('/v1/connections/:connectionId/exports', read, (r) =>
    service.list(principalOf(r), idParam(r, 'connectionId')),
  );
  app.get('/v1/exports/:exportImportId', read, (r) =>
    service.get(principalOf(r), idParam(r, 'exportImportId')),
  );
  app.put('/v1/exports/:exportImportId/projects', read, (r) =>
    service.choose(
      principalOf(r),
      idParam(r, 'exportImportId'),
      parseBody(chooseProjectsBody, r.body).scopeIds,
    ),
  );
}
