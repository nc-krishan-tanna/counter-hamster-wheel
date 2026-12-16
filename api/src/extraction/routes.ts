/**
 * U9's internal routes for the worker (C1 internal tag `extraction`; security design SC4, BR6.7):
 * route class `internal`, so only on the internal address, only with the worker's system
 * credential, the organisation from `X-Organisation-Id`. Bodies are strict zod schemas; every id
 * is checked inside the organisation's transaction, so another organisation's run or document is
 * `404`, and a wrong state or a lost lease is `409`. Not in the public OpenAPI (U8 precedent).
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { ProblemError } from '../domain/errors.ts';
import { idParam, organisationOf, parseBody } from '../ingestion/index.ts';
import { routeSchema } from '../openapi.ts';
import type { Extraction } from './service.ts';

const uuid = z.uuid();
const hash = z.string().regex(/^[0-9a-f]{1,128}$/i);
const passageHash = z.string().min(1).max(128);
const excerpt = z.string().max(1000).nullable();
const DEFER = [
  'not-configured',
  'timeout',
  'connection',
  'rate-limited',
  'provider-error',
  'busy',
  'cap',
  'lease',
] as const;
const TRIGGERS = [
  'scheduled',
  'push',
  'sync-now',
  'first-run',
  'continuation',
  'export',
  'upload',
] as const;
/** BR8.1: a batch is at most 50 passages; a model reply at most 200 statements. */
const BATCH_MAX = 50;
const STATEMENTS_MAX = 200;

export const openRunBody = z.strictObject({
  sourceDocumentId: uuid,
  contentHash: hash,
  changedAt: z.iso.datetime({ offset: true }),
  queue: z.enum(['changed', 'backfill']),
  trigger: z.enum(TRIGGERS).nullable(),
  jobCreatedAt: z.iso.datetime({ offset: true }),
});
const reserveBody = z.strictObject({
  batchIndex: z.number().int().min(0),
  size: z.number().int().min(1).max(BATCH_MAX),
});
const pauseBody = z.strictObject({ reason: z.enum([...DEFER, 'invalid-output']) });
const statement = z.strictObject({
  fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
  confidence: z.enum(['high', 'medium', 'low']),
  match: z.enum(['already-says', 'changes-item', 'new-item']).nullable(),
  targetItemId: uuid.nullable(),
  outcome: z.enum([
    'proposed',
    'sighted-item',
    'sighted-open-proposal',
    'sighted-rejected-proposal',
    're-raised',
    'dropped-low-confidence',
    'failed',
  ]),
  proposalId: uuid.nullable(),
  excerpt,
  passageStart: z.number().int().min(0),
  passageEnd: z.number().int().min(0),
});
const batchBody = z.strictObject({
  batchIndex: z.number().int().min(0),
  passageHashes: z.array(passageHash).max(BATCH_MAX),
  statements: z.array(statement).max(STATEMENTS_MAX),
});
const sightBody = z.strictObject({
  runId: uuid,
  subjectKind: z.enum(['item', 'proposal']),
  subjectId: uuid,
  excerpt,
});
const finishBody = z.strictObject({ end: z.enum(['done', 'gone', 'superseded']) });
const nearbyQuery = z.strictObject({
  targetItemId: z.union([uuid, z.literal('new')]),
  fingerprint: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
});

export function registerExtractionInternalRoutes(app: FastifyInstance, x: Extraction) {
  const internal = { config: { routeClass: 'internal' as const } };
  const run = (r: FastifyRequest) => idParam(r, 'runId');

  app.post('/internal/extraction/runs', internal, async (r) => {
    const b = parseBody(openRunBody, r.body);
    return x.openRun(organisationOf(r), {
      ...b,
      changedAt: new Date(b.changedAt),
      jobCreatedAt: new Date(b.jobCreatedAt),
    });
  });
  app.post('/internal/extraction/runs/:runId/claim', internal, async (r) =>
    x.claim(organisationOf(r), run(r)),
  );
  app.post('/internal/extraction/runs/:runId/renew', internal, async (r) =>
    x.renew(organisationOf(r), run(r)),
  );
  app.post('/internal/extraction/runs/:runId/reservations', internal, async (r) =>
    x.reserve(organisationOf(r), run(r), parseBody(reserveBody, r.body)),
  );
  app.post('/internal/extraction/runs/:runId/pause', internal, async (r) =>
    x.pause(organisationOf(r), run(r), parseBody(pauseBody, r.body)),
  );
  app.post('/internal/extraction/runs/:runId/batches', internal, async (r) =>
    x.recordBatch(organisationOf(r), run(r), parseBody(batchBody, r.body)),
  );
  app.post('/internal/extraction/runs/:runId/finish', internal, async (r) =>
    x.finish(organisationOf(r), run(r), parseBody(finishBody, r.body).end),
  );
  app.get(
    '/internal/extraction/source-documents/:sourceDocumentId/read-passages',
    internal,
    async (r) => x.readPassages(organisationOf(r), idParam(r, 'sourceDocumentId')),
  );
  app.post('/internal/extraction/sightings', internal, async (r) => {
    const { runId, ...body } = parseBody(sightBody, r.body);
    return x.sight(organisationOf(r), runId, body);
  });
  app.get('/internal/extraction/proposals/nearby', internal, async (r) => {
    const q = parseBody(nearbyQuery, r.query);
    return x.nearby(organisationOf(r), {
      target: q.targetItemId,
      ...(q.fingerprint ? { fingerprint: q.fingerprint } : {}),
    });
  });
}

/** SD2 (C1 settings tag): the Admin's extraction status and daily passage cap. */
export function registerExtractionSettingsRoutes(app: FastifyInstance, x: Extraction) {
  const admin = (method: 'get' | 'put', path: string) => ({
    schema: routeSchema(path, method),
    config: { routeClass: 'org-signed-in' as const, action: 'admin' as const },
  });
  const principal = (r: FastifyRequest) => {
    if (!r.principal) throw new ProblemError('unauthenticated');
    return r.principal;
  };
  const capBody = z.strictObject({ dailyPassageCap: z.number().int().min(0).max(100_000) });
  app.get(
    '/v1/settings/ai/extraction-status',
    admin('get', '/settings/ai/extraction-status'),
    async (r) => x.status(principal(r).organisationId),
  );
  app.get('/v1/settings/ai/extraction', admin('get', '/settings/ai/extraction'), async (r) =>
    x.settings(principal(r).organisationId),
  );
  app.put('/v1/settings/ai/extraction', admin('put', '/settings/ai/extraction'), async (r) => {
    const p = principal(r);
    return x.saveSettings(p.organisationId, p.id, parseBody(capBody, r.body).dailyPassageCap);
  });
}
