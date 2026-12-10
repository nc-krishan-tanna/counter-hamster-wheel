/**
 * `POST /v1/uploads` and `GET /v1/uploads/{sourceDocumentId}` (W8; BR5.1, BR5.2, BR5.4, BR5.5;
 * security design, Uploads and extraction; NFR4.5, NFR10.3, NFR10.8).
 *
 * The role is checked by U2's pipeline (`action: 'propose'`) in `onRequest`, before
 * `@fastify/multipart` reads a byte, so a Reader gets 403 with nothing read. The id is fixed from
 * the `Idempotency-Key` before the body is read. The type is judged from the first bytes, never
 * the name; then the file streams to `<org>/uploads/<id>` in 5 MB parts and stops at 25 MB + 1
 * byte (413, partial object deleted). 202 only after the object is written and the row and
 * `upload.process` job are committed together; a store that cannot be reached is 503.
 */
import { extname } from 'node:path';
import { Readable } from 'node:stream';
import multipart from '@fastify/multipart';
import type { FastifyInstance } from 'fastify';
import { fileTypeFromBuffer } from 'file-type';
import { ProblemError } from '../domain/errors.ts';
import type { IngestionCore } from './core.ts';
import { idParam, principalOf } from './internal-routes.ts';
import { objectKeys, StorageError } from './object-store.ts';
import { uploadIdFor, type UploadService } from './upload-service.ts';

/** BR5.2: 1 byte to 25 MB. */
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
/** Text and Markdown must be valid UTF-8 in this much of the start (security design). */
const HEAD_BYTES = 64 * 1024;

const OOXML = {
  'word/document.xml': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'ppt/presentation.xml':
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'xl/workbook.xml': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
} as const;

const ALLOWED_TYPES = 'PDF, Word, PowerPoint, Excel, plain text or Markdown';

const refuse = (field: string, message: string) =>
  new ProblemError('validation-failed', [{ field, message }]);

/** BR5.2: the media type from the bytes, or null when it is none of the allowed types. */
export async function sniffType(head: Buffer, filename: string): Promise<string | null> {
  const found = await fileTypeFromBuffer(head);
  if (found?.mime === 'application/pdf') return found.mime;
  if (head.subarray(0, 4).equals(Buffer.from('PK\x03\x04', 'latin1'))) {
    // OOXML packages are told apart by their main part's name in the local headers.
    const names = head.toString('latin1');
    for (const [part, mime] of Object.entries(OOXML)) if (names.includes(part)) return mime;
    return null;
  }
  if (found) return null;
  try {
    // `stream: true` lets a character cut at the end of the head through.
    const text = new TextDecoder('utf-8', { fatal: true }).decode(head, { stream: true });
    if (text.includes('\0')) return null;
  } catch {
    return null;
  }
  return ['.md', '.markdown'].includes(extname(filename).toLowerCase())
    ? 'text/markdown'
    : 'text/plain';
}

/** Reads at least `bytes` from the start of a stream (less at its end); the rest stays readable. */
export async function splitHead(source: Readable, bytes: number) {
  const it = source[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
  const parts: Buffer[] = [];
  let size = 0;
  let done = false;
  while (size < bytes) {
    const next = await it.next();
    if (next.done) {
      done = true;
      break;
    }
    parts.push(next.value);
    size += next.value.length;
  }
  const head = Buffer.concat(parts);
  async function* whole() {
    yield head;
    if (done) return;
    for (let next = await it.next(); !next.done; next = await it.next()) yield next.value;
  }
  return { head, rest: whole };
}

function titleOf(filename: string | undefined) {
  const name = (filename ?? '').replace(/[\\/]/g, '_').trim().slice(0, 500);
  return name || 'Upload';
}

export function registerUploadRoutes(
  app: FastifyInstance,
  deps: { core: IngestionCore; uploads: UploadService },
) {
  const { core, uploads } = deps;
  const refused = (organisationId: string, code: string) => {
    core.metrics.uploads.inc({ outcome: code });
    core.log('upload.refused', { organisationId, code });
  };

  void app.register(async (scope) => {
    await scope.register(multipart, {
      // Truncate past the limit instead of throwing: the handler answers 413 and cleans up.
      throwFileSizeLimit: false,
      limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 0, parts: 1 },
    });

    scope.post(
      '/v1/uploads',
      { config: { routeClass: 'org-signed-in', action: 'propose' } },
      async (request, reply) => {
        const principal = principalOf(request);
        const org = principal.organisationId;
        const key = request.headers['idempotency-key'];
        if (typeof key !== 'string' || key.length < 1 || key.length > 200)
          throw refuse('Idempotency-Key', 'Send an Idempotency-Key header.');
        const sourceDocumentId = uploadIdFor(org, principal.id, key);
        const first = await uploads.existing(org, sourceDocumentId);
        if (first) return reply.code(202).send(first);
        if (!request.isMultipart()) throw refuse('file', 'Send the file as multipart form data.');

        const file = await request.file();
        if (!file) throw refuse('file', 'Send one file.');
        const { head, rest } = await splitHead(file.file, HEAD_BYTES);
        if (head.length === 0) {
          refused(org, 'empty');
          throw refuse('file', 'The file is empty.');
        }
        const mediaType = await sniffType(head, file.filename);
        if (!mediaType) {
          refused(org, 'unsupported-type');
          throw refuse('file', `This type of file cannot be uploaded. Allowed: ${ALLOWED_TYPES}.`);
        }

        const objectKey = objectKeys.upload(org, sourceDocumentId);
        const store = core.store.forOrganisation(org);
        let byteSize = 0;
        const counted = Readable.from(
          (async function* () {
            for await (const chunk of rest()) {
              byteSize += chunk.length;
              yield chunk;
            }
          })(),
        );
        try {
          await store.putStream(objectKey, counted, { contentType: mediaType });
        } catch (error) {
          if (error instanceof StorageError) {
            refused(org, 'storage-unavailable');
            throw new ProblemError('dependency-unavailable');
          }
          throw error;
        }
        const cleanUp = () =>
          store
            .delete(objectKey)
            .catch(() => core.log('storage.error', { organisationId: org, operation: 'delete' }));
        if (file.file.truncated) {
          await cleanUp();
          refused(org, 'too-large');
          throw new ProblemError('payload-too-large', [
            { field: 'file', message: 'The file is larger than 25 MB.' },
          ]);
        }
        try {
          const created = await uploads.create(org, {
            sourceDocumentId,
            title: titleOf(file.filename),
            mediaType,
            byteSize,
            uploadedBy: principal.id,
          });
          core.metrics.uploads.inc({ outcome: 'accepted' });
          core.log('upload.accepted', { organisationId: org, sourceDocumentId, mediaType });
          return await reply.code(202).send(created);
        } catch (error) {
          await cleanUp();
          throw error;
        }
      },
    );
  });

  app.get(
    '/v1/uploads/:sourceDocumentId',
    { config: { routeClass: 'org-signed-in', action: 'read' } },
    async (request) => uploads.status(principalOf(request), idParam(request, 'sourceDocumentId')),
  );
}
