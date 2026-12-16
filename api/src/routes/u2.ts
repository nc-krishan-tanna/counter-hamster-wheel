/**
 * U2's /v1 routes (C1 identity, organisation and settings tags), hosted sign-up at the bare
 * address, self-hosted first run, and the worker's internal email lookup. Each is validated
 * against `api/openapi/v1.yaml` and registered under its route class (security design).
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { RouteContext } from '../app.ts';
import type { Principal } from '../access/principal.ts';
import type { Action } from '../identity/index.ts';
import { ProblemError } from '../domain/errors.ts';
import { fastifyPath, routeSchema } from '../openapi.ts';

function principalOf(request: FastifyRequest): Principal {
  if (!request.principal) throw new ProblemError('unauthenticated');
  return request.principal;
}

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';

export function registerU2Routes(app: FastifyInstance, ctx: RouteContext) {
  const u2 = ctx.u2;
  const signedIn = (
    method: Method,
    path: string,
    action: Action,
    installMode?: 'hosted' | 'self-hosted',
  ) => ({
    url: fastifyPath(path),
    method: method.toUpperCase() as 'GET',
    schema: routeSchema(path, method),
    config: {
      routeClass: 'org-signed-in' as const,
      action,
      ...(installMode ? { installMode } : {}),
    },
  });
  const page = (request: FastifyRequest) => request.query as { limit: number; cursor?: string };
  // Path parameters, present and validated by the route schema.
  const params = (request: FastifyRequest) =>
    request.params as Record<
      'userId' | 'groupId' | 'invitationId' | 'serviceAccountId' | 'kind' | 'subjectId',
      string
    >;

  app.route({ ...signedIn('get', '/me', 'read'), handler: async (r) => u2.me(principalOf(r)) });

  app.route({
    ...signedIn('get', '/users', 'admin'),
    handler: async (r) => u2.listPeople(principalOf(r), page(r)),
  });

  app.route({
    ...signedIn('patch', '/users/{userId}', 'admin'),
    handler: async (r) => {
      const p = principalOf(r);
      const { userId } = params(r);
      const body = r.body as { role?: string; status?: 'active' | 'deactivated' };
      if (body.role) await u2.changeRole(p, userId, body.role);
      if (body.status) await u2.setPersonStatus(p, userId, body.status);
      return {
        userId,
        ...(body.role ? { role: body.role } : {}),
        ...(body.status ? { status: body.status } : {}),
      };
    },
  });

  app.route({
    ...signedIn('post', '/users/{userId}/export', 'admin'),
    handler: async (r) => u2.exportPerson(principalOf(r), params(r).userId),
  });

  app.route({
    ...signedIn('post', '/users/{userId}/erasure', 'admin'),
    handler: async (r, reply) => {
      await u2.erasePerson(principalOf(r), params(r).userId);
      return reply.code(204).send();
    },
  });

  app.route({
    ...signedIn('post', '/invitations', 'admin'),
    handler: async (r, reply) =>
      reply
        .code(201)
        .send(await u2.invite(principalOf(r), r.body as { email: string; role: string })),
  });

  app.route({
    ...signedIn('post', '/invitations/{invitationId}/resend', 'admin'),
    handler: async (r) => u2.resendInvitation(principalOf(r), params(r).invitationId),
  });

  app.route({
    ...signedIn('delete', '/invitations/{invitationId}', 'admin'),
    handler: async (r, reply) => {
      await u2.cancelInvitation(principalOf(r), params(r).invitationId);
      return reply.code(204).send();
    },
  });

  app.route({
    ...signedIn('get', '/groups', 'read'),
    handler: async (r) => ({ groups: await u2.listGroups(principalOf(r)) }),
  });

  app.route({
    ...signedIn('post', '/groups', 'admin'),
    handler: async (r, reply) =>
      reply
        .code(201)
        .send(
          await u2.createGroup(
            principalOf(r),
            r.body as { name: string; role: string; memberUserIds: string[] },
          ),
        ),
  });

  app.route({
    ...signedIn('patch', '/groups/{groupId}', 'admin'),
    handler: async (r) => u2.changeGroup(principalOf(r), params(r).groupId, r.body as object),
  });

  app.route({
    ...signedIn('delete', '/groups/{groupId}', 'admin'),
    handler: async (r, reply) => {
      await u2.removeGroup(principalOf(r), params(r).groupId);
      return reply.code(204).send();
    },
  });

  app.route({
    ...signedIn('get', '/service-accounts', 'admin'),
    handler: async (r) => u2.listServiceAccounts(principalOf(r)),
  });

  app.route({
    ...signedIn('post', '/service-accounts', 'admin'),
    handler: async (r, reply) =>
      reply
        .code(201)
        .send(
          await u2.createServiceAccount(principalOf(r), r.body as { name: string; role: string }),
        ),
  });

  app.route({
    ...signedIn('delete', '/service-accounts/{serviceAccountId}', 'admin'),
    handler: async (r, reply) => {
      await u2.revokeServiceAccount(principalOf(r), params(r).serviceAccountId);
      return reply.code(204).send();
    },
  });

  app.route({
    ...signedIn('post', '/chat-workspaces', 'admin'),
    handler: async (r, reply) =>
      reply
        .code(201)
        .send(
          await u2.linkWorkspace(
            principalOf(r),
            r.body as { platform: 'slack' | 'teams'; externalWorkspaceId: string },
          ),
        ),
  });

  app.route({
    ...signedIn('get', '/organisation', 'read'),
    handler: async (r) => {
      const o = await u2.organisation(principalOf(r));
      if (!o) throw new ProblemError('not-found');
      return o;
    },
  });

  app.route({
    url: fastifyPath('/organisation/public'),
    method: 'GET',
    config: { routeClass: 'org-public' },
    handler: async (r) => {
      const o = await u2.organisationById(r.organisation?.organisationId ?? '');
      if (!o) throw new ProblemError('not-found');
      // U19 (CC9): hosted, and whether self-hosted first-run setup is open.
      return {
        name: o.name,
        status: o.status,
        ...(await ctx.webAdmin.publicFields(o.organisationId)),
      };
    },
  });

  app.route({
    ...signedIn('get', '/organisation/support-access', 'admin', 'hosted'),
    handler: async (r) => u2.supportLog(principalOf(r), page(r)),
  });

  app.route({
    ...signedIn('get', '/organisation/admin-activity', 'admin'),
    handler: async (r) => u2.adminActivity(principalOf(r), page(r)),
  });

  app.route({
    ...signedIn('get', '/settings/organisation', 'read'),
    // U19 (CC8): an Admin also gets the setup guide's step and finishing time.
    handler: async (r) => ctx.webAdmin.readOrganisationSettings(principalOf(r)),
  });

  app.route({
    ...signedIn('put', '/settings/organisation', 'admin'),
    // U19 (CC7, CC8): logoRef must be this organisation's upload; the setup guide is kept too.
    handler: async (r) => ctx.webAdmin.saveOrganisationSettings(principalOf(r), r.body as object),
  });

  app.route({
    url: fastifyPath('/signup'),
    method: 'POST',
    schema: routeSchema('/signup', 'post'),
    config: { routeClass: 'bare', installMode: 'hosted' },
    handler: async (r, reply) => {
      const created = await u2.signUp(r.body as never, r.ip);
      return reply
        .code(201)
        .send({ organisationId: created.organisationId, url: u2.origin(created.address) });
    },
  });

  app.route({
    url: fastifyPath('/setup'),
    method: 'POST',
    schema: routeSchema('/setup', 'post'),
    config: { routeClass: 'first-run', installMode: 'self-hosted' },
    handler: async (r, reply) =>
      reply
        .code(201)
        .send(
          await u2.claimFirstRun(
            r.organisation?.organisationId ?? '',
            r.body as { name: string; email: string; password: string },
          ),
        ),
  });

  // The worker's lookup at send time (NFR10.2), on the internal address only.
  app.route({
    url: '/internal/emails/:kind/:subjectId',
    method: 'GET',
    config: { routeClass: 'internal' },
    handler: async (r) => {
      const { kind, subjectId } = params(r);
      const message = await u2.emailMessage(r.organisation?.organisationId ?? '', kind, subjectId);
      if (!message) throw new ProblemError('not-found');
      return message;
    },
  });
}
