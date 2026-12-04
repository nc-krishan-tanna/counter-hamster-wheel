/**
 * The worker's `/internal/ingestion/*` routes (functional spec, Where each part runs; security
 * design, Route protection): route class `internal`, so only on the internal address, only with
 * the worker's system credential, and the organisation from `X-Organisation-Id`. Bodies are
 * checked with the strict zod schemas in `wire.ts`; nothing here is reachable through Caddy.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { z } from 'zod';
import { ProblemError } from '../domain/errors.ts';
import type { Ingestion } from './index.ts';
import { finishBody, pageCheckBody, pageCommitBody, startBody } from './wire.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A page commit carries up to 500 paragraph indexes: larger than the 1 MB default. */
export const COMMIT_BODY_LIMIT = 16 * 1024 * 1024;

export function organisationOf(request: FastifyRequest): string {
  const id = request.organisation?.organisationId;
  if (!id) throw new ProblemError('not-found');
  return id;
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
    async (r) =>
      sync.start(
        organisationOf(r),
        idParam(r, 'connectionId'),
        parseBody(startBody, r.body).trigger,
      ),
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
}
