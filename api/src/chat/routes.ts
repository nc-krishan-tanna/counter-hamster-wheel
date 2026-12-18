/**
 * Chat assistant routes (functional spec, C6). Admin: connect, list, replace keys and remove chat
 * apps under `/v1/chat-workspaces`, validated against the OpenAPI file; the keys are never in an
 * answer. Internal: what the `chatbot` calls on the internal address with its own system token
 * (route class `internal-chatbot`): key lookup by address, identities, delivery reads, health and
 * its periodic report.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Keyring } from '@ce/db/ai-key-seal';
import type { Principal } from '../access/principal.ts';
import { expectedOrigin } from '../access/origin.ts';
import type { ServiceDeps } from '../deps.ts';
import { ProblemError } from '../domain/errors.ts';
import { fastifyPath, routeSchema } from '../openapi.ts';
import type { ChatObservations } from './observations.ts';
import type { PlatformChecker } from './platform-check.ts';
import {
  createChatAdmin,
  deliveryMessage,
  healthUpdate,
  lookupByAddress,
  markDelivered,
  recordIdentity,
  type ConnectBody,
} from './services.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const identityBody = z
  .object({
    platform: z.enum(['slack', 'teams']),
    externalWorkspaceId: z.string().min(1).max(200),
    externalUserId: z.string().min(1).max(200),
    email: z.string().email().max(320).optional(),
    dmReference: z.record(z.string(), z.string().max(500)).optional(),
  })
  .strict();
const healthBody = z.object({ status: z.enum(['active', 'failing']) }).strict();

function parse<S extends z.ZodType>(schema: S, body: unknown): z.output<S> {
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

/** Fastify strips unknown fields; a chat app body names none it does not know (BR5.1). */
const CREDENTIAL_KEYS = [
  'botToken',
  'signingSecret',
  'appId',
  'appPassword',
  'tenantId',
  'displayName',
];
const refuseUnknownFields = (body: unknown) => {
  const b = body as { credentials?: Record<string, unknown> } | null;
  const bad = Object.keys(b ?? {}).filter((k) => !['platform', 'credentials'].includes(k));
  const badCredentials = Object.keys(b?.credentials ?? {}).filter(
    (k) => !CREDENTIAL_KEYS.includes(k),
  );
  if (bad.length + badCredentials.length > 0)
    throw new ProblemError('validation-failed', [
      { field: 'body', message: 'Only platform and credentials may be sent.' },
    ]);
};

const principalOf = (request: FastifyRequest): Principal => {
  if (!request.principal) throw new ProblemError('unauthenticated');
  return request.principal;
};
const idOf = (request: FastifyRequest, name: string) => {
  const value = (request.params as Record<string, string>)[name] ?? '';
  if (!UUID.test(value)) throw new ProblemError('not-found');
  return value.toLowerCase();
};
const organisationOf = (request: FastifyRequest) => {
  const id = request.organisation?.organisationId;
  if (!id) throw new ProblemError('not-found');
  return id;
};

export interface ChatRouteDeps {
  services: ServiceDeps;
  keyring: Keyring;
  checker: PlatformChecker;
  observations: ChatObservations;
  site: { baseDomain: string; publicPort: number };
}

export function registerChatRoutes(app: FastifyInstance, d: ChatRouteDeps) {
  const admin = createChatAdmin({ services: d.services, keyring: d.keyring, checker: d.checker });
  const signedIn = (method: 'get' | 'post' | 'put' | 'delete', path: string) => ({
    url: fastifyPath(path),
    method: method.toUpperCase() as 'GET',
    schema: routeSchema(path, method),
    config: { routeClass: 'org-signed-in' as const, action: 'admin' as const },
  });

  app.route({
    ...signedIn('get', '/chat-workspaces'),
    handler: async (r) => admin.list(principalOf(r)),
  });
  app.route({
    ...signedIn('post', '/chat-workspaces'),
    preValidation: async (r) => refuseUnknownFields(r.body),
    handler: async (r, reply) => {
      const body = r.body as { platform: 'slack' | 'teams'; credentials: Record<string, string> };
      // The schema allows either platform's fields; each platform needs its own (BR5.1).
      const need =
        body.platform === 'slack'
          ? ['botToken', 'signingSecret']
          : ['appId', 'appPassword', 'tenantId'];
      const wanted = need.filter((k) => !body.credentials[k]);
      if (wanted.length > 0)
        throw new ProblemError(
          'validation-failed',
          wanted.map((k) => ({ field: `credentials.${k}`, message: 'Required.' })),
        );
      const out = await admin.connect(principalOf(r), body as unknown as ConnectBody);
      return reply.code(out.created ? 201 : 200).send(out);
    },
  });
  app.route({
    ...signedIn('put', '/chat-workspaces/{chatWorkspaceId}/credentials'),
    handler: async (r) => ({
      chatWorkspace: await admin.replaceCredentials(
        principalOf(r),
        idOf(r, 'chatWorkspaceId'),
        r.body as Parameters<typeof admin.replaceCredentials>[2],
      ),
    }),
  });
  app.route({
    ...signedIn('delete', '/chat-workspaces/{chatWorkspaceId}'),
    handler: async (r, reply) => {
      await admin.remove(principalOf(r), idOf(r, 'chatWorkspaceId'));
      return reply.code(204).send();
    },
  });

  // The chatbot, on the internal address, with its own token (SD2).
  const withOrganisation = { routeClass: 'internal-chatbot' as const };
  const noOrganisation = { routeClass: 'internal-chatbot' as const, noOrganisation: true };

  app.get(
    '/internal/chat/organisations/by-address/:address',
    { config: noOrganisation },
    async (r) => {
      const { address } = r.params as { address: string };
      const { platform } = r.query as { platform?: string };
      if (platform !== 'slack' && platform !== 'teams')
        throw new ProblemError('validation-failed', [{ field: 'platform', message: 'Not valid.' }]);
      // The chatbot passes the request's host; the first label is the organisation's address.
      const host = address.toLowerCase().replace(/:\d+$/, '');
      const label = host.endsWith(`.${d.site.baseDomain.toLowerCase()}`)
        ? host.slice(0, -(d.site.baseDomain.length + 1))
        : host;
      const found = await lookupByAddress(
        { services: d.services, keyring: d.keyring },
        label,
        platform,
      );
      if (!found) throw new ProblemError('not-found');
      return found;
    },
  );

  app.post('/internal/chat/identities', { config: withOrganisation }, async (r) =>
    recordIdentity({ services: d.services }, organisationOf(r), parse(identityBody, r.body)),
  );

  app.get('/internal/chat/notifications/:id', { config: withOrganisation }, async (r) =>
    deliveryMessage(
      { services: d.services, keyring: d.keyring },
      organisationOf(r),
      idOf(r, 'id'),
      { origin: expectedOrigin({ address: r.organisation?.address ?? '', ...d.site }) },
    ),
  );

  app.post(
    '/internal/chat/notifications/:id/chat-delivered',
    { config: withOrganisation },
    async (r, reply) => {
      await markDelivered({ services: d.services }, organisationOf(r), idOf(r, 'id'));
      return reply.code(204).send();
    },
  );

  app.post(
    '/internal/chat/workspaces/:id/health',
    { config: withOrganisation },
    async (r, reply) => {
      await healthUpdate(
        { db: d.services.db, notify: d.services.notify },
        organisationOf(r),
        idOf(r, 'id'),
        parse(healthBody, r.body).status,
      );
      return reply.code(204).send();
    },
  );

  app.post('/internal/chat/observations', { config: noOrganisation }, async (r, reply) => {
    d.observations.accept(r.body);
    return reply.code(204).send();
  });
}
