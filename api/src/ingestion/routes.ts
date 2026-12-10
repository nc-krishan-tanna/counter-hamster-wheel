/**
 * U8's public routes (C1 tag `connections`; security design, Route protection), registered from
 * `app.ts` under U2's route classes and principal hooks: connections (Admin only), the push
 * address (route class `bare`, no session), uploads and source documents. Bodies are checked with
 * strict zod schemas, so an unknown field is a 422 rather than silently dropped.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { createConnectionBody, patchConnectionBody } from './connections-service.ts';
import type { Ingestion } from './index.ts';
import { idParam, parseBody, principalOf } from './internal-routes.ts';
import { registerExportRoutes } from './export-routes.ts';
import { registerUploadRoutes } from './upload-routes.ts';

/** Security design, Push intake: a provider's call is at most 1 MB. */
export const PUSH_BODY_LIMIT = 1024 * 1024;

/** Header values as the connector contract takes them: one string per lower-case name. */
function headersOf(request: FastifyRequest): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(request.headers))
    if (value !== undefined)
      out[name.toLowerCase()] = Array.isArray(value) ? value.join(', ') : value;
  return out;
}

/** The push address's query (U11 NFR5.24): string values only, the first 10 keys. */
const PUSH_QUERY_KEYS = 10;
function queryOf(query: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!query || typeof query !== 'object') return out;
  for (const [name, value] of Object.entries(query).slice(0, PUSH_QUERY_KEYS))
    if (typeof value === 'string') out[name] = value;
  return out;
}

export function registerIngestionRoutes(app: FastifyInstance, ingestion: Ingestion) {
  const signedIn = { config: { routeClass: 'org-signed-in' as const, action: 'read' as const } };
  const admin = { config: { routeClass: 'org-signed-in' as const, action: 'admin' as const } };
  const conns = ingestion.connections;
  registerUploadRoutes(app, ingestion);
  registerExportRoutes(app, ingestion);

  // W2, W3, BR4.4: the Admin's connections.
  app.get('/v1/connector-kinds', admin, (r) => conns.kinds(principalOf(r)));
  app.get('/v1/connections', admin, (r) => conns.list(principalOf(r)));
  app.post('/v1/connections', admin, async (r, reply) =>
    reply
      .code(201)
      .send(await conns.create(principalOf(r), parseBody(createConnectionBody, r.body))),
  );
  app.patch('/v1/connections/:connectionId', admin, (r) =>
    conns.patch(principalOf(r), idParam(r, 'connectionId'), parseBody(patchConnectionBody, r.body)),
  );
  app.delete('/v1/connections/:connectionId', admin, async (r, reply) => {
    await conns.remove(principalOf(r), idParam(r, 'connectionId'));
    return reply.code(204).send();
  });
  app.get('/v1/connections/:connectionId/scope-options', admin, (r) =>
    conns.scopeOptions(principalOf(r), idParam(r, 'connectionId')),
  );
  app.post('/v1/connections/:connectionId/sync', admin, async (r, reply) =>
    reply.code(202).send(await conns.syncNow(principalOf(r), idParam(r, 'connectionId'))),
  );

  // W7: the provider's push. Any content type, read as bytes for the signature check.
  void app.register(async (push) => {
    push.removeAllContentTypeParsers();
    push.addContentTypeParser('*', { parseAs: 'buffer' }, (_r, body, done) => done(null, body));
    push.post(
      '/v1/connector-push/:pushToken',
      { config: { routeClass: 'bare' }, bodyLimit: PUSH_BODY_LIMIT },
      async (r, reply) => {
        const pushToken = (r.params as { pushToken?: string }).pushToken ?? '';
        const outcome = await ingestion.pushIntake({
          pushToken,
          ip: r.ip,
          headers: headersOf(r),
          query: queryOf(r.query),
          body: Buffer.isBuffer(r.body) ? r.body : Buffer.alloc(0),
        });
        if (outcome.kind === 'challenge')
          return reply
            .code(outcome.response.status)
            .type(outcome.response.contentType)
            .send(outcome.response.body);
        return reply.code(202).send({});
      },
    );
  });

  // W9 (BR6.2): metadata by visibility; text and raw links for Admins.
  app.get('/v1/source-documents/:sourceDocumentId', signedIn, (r) =>
    ingestion.sources.read(principalOf(r), idParam(r, 'sourceDocumentId')),
  );
  app.get('/v1/source-documents/:sourceDocumentId/raw', signedIn, (r) =>
    ingestion.sources.rawLink(principalOf(r), idParam(r, 'sourceDocumentId')),
  );
}
