/**
 * The worker's `/internal/ingestion/*` routes (functional spec, Where each part runs; security
 * design, Route protection): route class `internal`, so only on the internal address, only with
 * the worker's system credential, and the organisation from `X-Organisation-Id`. Bodies are
 * checked with the strict zod schemas in `wire.ts`; nothing here is reachable through Caddy.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { z } from 'zod';
import type { Principal } from '../access/principal.ts';
import { ProblemError } from '../domain/errors.ts';
import type { Ingestion } from './index.ts';
import {
  finishBody,
  pageCheckBody,
  pageCommitBody,
  pushRecordBody,
  pushSetupBody,
  startBody,
  syncRequestBody,
  uploadResultBody,
  exportFailBody,
  scanResultBody,
} from './wire.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A page commit carries up to 500 paragraph indexes: larger than the 1 MB default. */
export const COMMIT_BODY_LIMIT = 16 * 1024 * 1024;

export function organisationOf(request: FastifyRequest): string {
  const id = request.organisation?.organisationId;
  if (!id) throw new ProblemError('not-found');
  return id;
}

/** The signed-in principal U2's pipeline set (public routes). */
export function principalOf(request: FastifyRequest): Principal {
  if (!request.principal) throw new ProblemError('unauthenticated');
  return request.principal;
}

export function idParam(request: FastifyRequest, name: string): string {
  const value = (request.params as Record<string, string>)[name] ?? '';
  if (!UUID.test(value)) throw new ProblemError('not-found');
  return value.toLowerCase();
}

/** zod at the boundary: field paths only in the problem, never the values (NFR6.1). */
export function parseBody<S extends z.ZodType>(schema: S, body: unknown): z.output<S> {
  const parsed = schema.safeParse(body ?? {});
  if (parsed.success) return parsed.data;
  throw new ProblemError(
    'validation-failed',
    parsed.error.issues.slice(0, 20).map((i) => ({
      field: i.path.map(String).join('.') || 'body',
      message: 'Not valid.',
    })),
  );
}

export function registerIngestionInternalRoutes(app: FastifyInstance, ingestion: Ingestion) {
  const internal = { routeClass: 'internal' as const };
  const sync = ingestion.sync;

  app.post(
    '/internal/ingestion/connections/:connectionId/sync-runs',
    { config: internal },
    async (r) => {
      const body = parseBody(startBody, r.body);
      return sync.start(
        organisationOf(r),
        idParam(r, 'connectionId'),
        body.trigger,
        body.exportImportId,
      );
    },
  );
  // U13 NFR10.12: the export import's claim renewal.
  app.post('/internal/ingestion/sync-runs/:syncRunId/renew', { config: internal }, async (r) =>
    sync.renew(organisationOf(r), idParam(r, 'syncRunId')),
  );
  app.post(
    '/internal/ingestion/sync-runs/:syncRunId/page-check',
    { config: internal, bodyLimit: COMMIT_BODY_LIMIT },
    async (r) =>
      sync.pageCheck(organisationOf(r), idParam(r, 'syncRunId'), parseBody(pageCheckBody, r.body)),
  );
  app.post(
    '/internal/ingestion/sync-runs/:syncRunId/page-commit',
    { config: internal, bodyLimit: COMMIT_BODY_LIMIT },
    async (r) =>
      sync.pageCommit(
        organisationOf(r),
        idParam(r, 'syncRunId'),
        parseBody(pageCommitBody, r.body),
      ),
  );
  app.post('/internal/ingestion/sync-runs/:syncRunId/finish', { config: internal }, async (r) =>
    sync.finish(organisationOf(r), idParam(r, 'syncRunId'), parseBody(finishBody, r.body)),
  );

  // W6: push setup, its record, listener stretches and the listener's change signal.
  const push = ingestion.push;
  app.post('/internal/ingestion/connections/:connectionId/push-setup', { config: internal }, (r) =>
    push.plan(
      organisationOf(r),
      idParam(r, 'connectionId'),
      parseBody(pushSetupBody, r.body).remove,
    ),
  );
  app.put('/internal/ingestion/connections/:connectionId/push', { config: internal }, (r) =>
    push.record(organisationOf(r), idParam(r, 'connectionId'), parseBody(pushRecordBody, r.body)),
  );
  app.post('/internal/ingestion/connections/:connectionId/listener', { config: internal }, (r) =>
    push.startListener(organisationOf(r), idParam(r, 'connectionId')),
  );
  app.delete('/internal/ingestion/connections/:connectionId/listener', { config: internal }, (r) =>
    push.endListener(organisationOf(r), idParam(r, 'connectionId')),
  );
  app.post(
    '/internal/ingestion/connections/:connectionId/sync-requests',
    { config: internal },
    async (r) => {
      parseBody(syncRequestBody, r.body);
      const queued = await sync.requestSync(organisationOf(r), idParam(r, 'connectionId'), 'push');
      return { queued };
    },
  );

  // W12: the extraction hand-off for U9.
  const sources = ingestion.sources;
  app.get(
    '/internal/ingestion/source-documents/:sourceDocumentId/versions/:contentHash',
    { config: internal },
    (r) =>
      sources.version(
        organisationOf(r),
        idParam(r, 'sourceDocumentId'),
        (r.params as { contentHash: string }).contentHash,
      ),
  );
  app.post(
    '/internal/ingestion/source-documents/:sourceDocumentId/versions/:contentHash/release',
    { config: internal },
    (r) =>
      sources.release(
        organisationOf(r),
        idParam(r, 'sourceDocumentId'),
        (r.params as { contentHash: string }).contentHash,
      ),
  );

  // W8: the upload's task (its assigned keys) and its result.
  const uploads = ingestion.uploads;
  app.get('/internal/ingestion/uploads/:sourceDocumentId', { config: internal }, (r) =>
    uploads.task(organisationOf(r), idParam(r, 'sourceDocumentId')),
  );
  app.post('/internal/ingestion/uploads/:sourceDocumentId/result', { config: internal }, (r) =>
    uploads.result(
      organisationOf(r),
      idParam(r, 'sourceDocumentId'),
      parseBody(uploadResultBody, r.body),
    ),
  );

  // U13 W4, W5: an export job's lookup, the scan's result, and a failed import.
  const exportsService = ingestion.exports;
  app.get('/internal/ingestion/exports/:exportImportId', { config: internal }, (r) =>
    exportsService.task(organisationOf(r), idParam(r, 'exportImportId')),
  );
  app.post('/internal/ingestion/exports/:exportImportId/scan-result', { config: internal }, (r) =>
    exportsService.scanResult(
      organisationOf(r),
      idParam(r, 'exportImportId'),
      parseBody(scanResultBody, r.body),
    ),
  );
  app.post('/internal/ingestion/exports/:exportImportId/fail', { config: internal }, (r) =>
    exportsService.fail(
      organisationOf(r),
      idParam(r, 'exportImportId'),
      parseBody(exportFailBody, r.body).reason,
    ),
  );
}
