/**
 * U7's notification routes (C1 tag `notifications`; security design, Who may call what): the
 * caller's inbox, marking read, and email preferences. Signed-in routes with U2's principal
 * pipeline; bodies and queries are validated against `api/openapi/v1.yaml` (NFR5.1 to NFR5.3).
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Principal } from '../access/principal.ts';
import { ProblemError } from '../domain/errors.ts';
import { fastifyPath, routeSchema } from '../openapi.ts';
import type { Inbox, Preference } from './inbox.ts';

function principalOf(request: FastifyRequest): Principal {
  if (!request.principal) throw new ProblemError('unauthenticated');
  return request.principal;
}

/** A signed-in route needing only `read`; the services refuse what a role or kind may not do. */
const signedIn = (method: 'get' | 'put' | 'post', path: string) => ({
  url: fastifyPath(path),
  method: method.toUpperCase() as 'GET',
  schema: routeSchema(path, method),
  config: { routeClass: 'org-signed-in' as const, action: 'read' as const },
});

const keysWithin = (value: unknown, allowed: string[]) =>
  typeof value !== 'object' ||
  value === null ||
  Object.keys(value).every((k) => allowed.includes(k));

function refuseUnknownFields(body: unknown) {
  const items = (body as { preferences?: unknown } | null)?.preferences;
  if (
    !keysWithin(body, ['preferences']) ||
    (Array.isArray(items) && !items.every((p) => keysWithin(p, ['kind', 'email', 'chat'])))
  )
    throw new ProblemError('validation-failed', [
      { field: 'preferences', message: 'Only kind, email and chat may be sent.' },
    ]);
}

export function registerNotificationRoutes(
  app: FastifyInstance,
  deps: { inbox: Inbox; chatAvailable?: boolean },
) {
  app.route({
    ...signedIn('get', '/notifications'),
    handler: async (r) =>
      deps.inbox.list(principalOf(r), r.query as { limit?: number; cursor?: string }),
  });
  app.route({
    ...signedIn('post', '/notifications/{notificationId}/read'),
    handler: async (r, reply) => {
      const { notificationId } = r.params as { notificationId: string };
      await deps.inbox.markRead(principalOf(r), notificationId);
      return reply.code(204).send();
    },
  });
  app.route({
    ...signedIn('get', '/notification-preferences'),
    handler: async (r) => ({
      ...(await deps.inbox.preferences(principalOf(r))),
      chatAvailable: deps.chatAvailable ?? false,
    }),
  });
  app.route({
    ...signedIn('put', '/notification-preferences'),
    // Fastify's validator strips unknown fields; BR2.6 refuses them (a web-inbox switch included).
    preValidation: async (r) => refuseUnknownFields(r.body),
    handler: async (r) => ({
      ...(await deps.inbox.setPreferences(
        principalOf(r),
        (r.body as { preferences: Preference[] }).preferences,
      )),
      chatAvailable: deps.chatAvailable ?? false,
    }),
  });
}
