/**
 * U7's freshness routes (C1 tag `notifications`; W3, W4): the caller's stale-and-due list and
 * "still correct" confirmations. Signed-in routes with U2's principal pipeline; the services
 * apply BR3.1 and the people-only rule (security design, Who may call what).
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Principal } from '../access/principal.ts';
import { ProblemError } from '../domain/errors.ts';
import { fastifyPath, routeSchema } from '../openapi.ts';
import type { Attention } from './attention.ts';
import type { Confirmations } from './confirm.ts';

function principalOf(request: FastifyRequest): Principal {
  if (!request.principal) throw new ProblemError('unauthenticated');
  return request.principal;
}

const signedIn = (method: 'get' | 'post', path: string) => ({
  url: fastifyPath(path),
  method: method.toUpperCase() as 'GET',
  schema: routeSchema(path, method),
  config: { routeClass: 'org-signed-in' as const, action: 'read' as const },
});

export function registerFreshnessRoutes(
  app: FastifyInstance,
  deps: { attention: Attention; confirmations: Confirmations },
) {
  app.route({
    ...signedIn('get', '/me/items/attention'),
    handler: async (r) => deps.attention.list(principalOf(r)),
  });
  app.route({
    ...signedIn('post', '/items/{itemId}/confirmations'),
    handler: async (r, reply) => {
      const { itemId } = r.params as { itemId: string };
      return reply.code(201).send(await deps.confirmations.confirm(principalOf(r), itemId));
    },
  });
}
