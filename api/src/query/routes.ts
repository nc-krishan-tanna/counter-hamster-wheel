/**
 * U14's routes (C1 `query`, conversations, life summary, `/settings/ask`; security design, Access
 * and Limits; NFR5.1 to NFR5.8). Shapes come from `api/openapi/v1.yaml`; the service checks the
 * fields it names (422 naming the field, unknown fields refused). Answers and conversation messages
 * share 60 a minute per organisation; search is not counted. The organisation and the caller come
 * from the signed-in principal, never from the request.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Principal } from '../access/principal.ts';
import { hitLimit, LIMITS } from '../access/rate-limits.ts';
import type { Db } from '../db/pool.ts';
import { ProblemError } from '../domain/errors.ts';
import type { Action } from '../identity/index.ts';
import { fastifyPath, routeSchema } from '../openapi.ts';
import type { ItemUrl } from './search.ts';
import type { KnowledgeQuery } from './service.ts';

function principalOf(request: FastifyRequest): Principal {
  if (!request.principal) throw new ProblemError('unauthenticated');
  return request.principal;
}

export function registerQueryRoutes(
  app: FastifyInstance,
  deps: {
    db: Db;
    query: KnowledgeQuery;
    /** The item address for the request's organisation (`<origin>/#/items/<id>`). */
    itemUrl: (request: FastifyRequest) => ItemUrl;
  },
) {
  const { query } = deps;
  const route = (method: 'get' | 'post' | 'put' | 'delete', path: string, action: Action) => ({
    url: fastifyPath(path),
    method: method.toUpperCase() as 'GET' | 'POST' | 'PUT' | 'DELETE',
    schema: routeSchema(path, method),
    config: { routeClass: 'org-signed-in' as const, action },
  });
  /** NFR5.7: shared by answers and conversation messages. */
  const limit = async (principal: Principal) => {
    const hit = await hitLimit(deps.db, LIMITS.askAnswer, principal.organisationId);
    if (hit.allowed) return;
    const refused = new ProblemError('rate-limited');
    refused.retryAfter = hit.retryAfterSeconds;
    throw refused;
  };
  const idOf = (request: FastifyRequest) =>
    (request.params as { conversationId: string }).conversationId;

  app.route({
    ...route('get', '/query/search', 'read'),
    handler: async (r) => {
      const q = r.query as { q?: string; type?: string; limit?: number };
      return query.search(
        principalOf(r),
        {
          q: q.q ?? '',
          ...(q.type ? { type: q.type } : {}),
          ...(q.limit !== undefined ? { limit: q.limit } : {}),
        },
        deps.itemUrl(r),
      );
    },
  });
  app.route({
    ...route('post', '/query/answers', 'read'),
    handler: async (r) => {
      const principal = principalOf(r);
      await limit(principal);
      return query.answer(principal, r.body, deps.itemUrl(r));
    },
  });
  app.route({
    ...route('get', '/conversations', 'read'),
    handler: async (r) => {
      const q = r.query as { cursor?: string; limit?: number };
      return query.listConversations(principalOf(r), q);
    },
  });
  app.route({
    ...route('post', '/conversations', 'read'),
    handler: async (r, reply) => {
      const principal = principalOf(r);
      await limit(principal);
      return reply
        .code(201)
        .send(await query.startConversation(principal, r.body, deps.itemUrl(r)));
    },
  });
  app.route({
    ...route('get', '/conversations/{conversationId}', 'read'),
    handler: async (r) => query.getConversation(principalOf(r), idOf(r)),
  });
  app.route({
    ...route('delete', '/conversations/{conversationId}', 'read'),
    handler: async (r, reply) => {
      await query.deleteConversation(principalOf(r), idOf(r));
      return reply.code(204).send();
    },
  });
  app.route({
    ...route('post', '/conversations/{conversationId}/messages', 'read'),
    handler: async (r, reply) => {
      const principal = principalOf(r);
      await limit(principal);
      return reply
        .code(201)
        .send(await query.postMessage(principal, idOf(r), r.body, deps.itemUrl(r)));
    },
  });
  app.route({
    ...route('get', '/items/{itemId}/life-summary', 'read'),
    handler: async (r) =>
      query.lifeSummary(principalOf(r), (r.params as { itemId: string }).itemId),
  });
  app.route({
    ...route('get', '/settings/ask', 'admin'),
    handler: async (r) => query.getAskSettings(principalOf(r)),
  });
  app.route({
    ...route('put', '/settings/ask', 'admin'),
    handler: async (r) => query.saveAskSettings(principalOf(r), r.body),
  });
}
