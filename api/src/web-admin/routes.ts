/**
 * U19's routes (functional spec, Contract changes CC1 to CC3, CC5 to CC7, CC10 to CC12; security
 * design): validated against `api/openapi/v1.yaml`, registered under U2's route classes with an
 * action, so the role is checked by the request pipeline before a handler runs. A JSON body is
 * read with a strict schema, so an unknown field is 422 rather than silently dropped.
 */
import multipart from '@fastify/multipart';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Principal } from '../access/principal.ts';
import { ProblemError } from '../domain/errors.ts';
import { fastifyPath, routeSchema } from '../openapi.ts';
import { MAX_LOGO_BYTES } from './logo.ts';
import type { WebAdmin } from './services.ts';

type Method = 'get' | 'post';
type Action = 'read' | 'propose' | 'admin';

const discardBody = z.object({ reason: z.string().max(500) }).strict();

/** Security design (Logo upload and serving): the logo can never run or load anything. */
export const LOGO_HEADERS = {
  'x-content-type-options': 'nosniff',
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  'cache-control': 'private, max-age=300',
} as const;

function principalOf(request: FastifyRequest): Principal {
  if (!request.principal) throw new ProblemError('unauthenticated');
  return request.principal;
}

function strict<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body ?? {});
  if (parsed.success) return parsed.data;
  throw new ProblemError(
    'validation-failed',
    parsed.error.issues.map((i) => ({
      field: i.path.join('.') || (i.code === 'unrecognized_keys' ? i.keys.join(',') : 'body'),
      message: 'Not valid.',
    })),
  );
}

export function registerWebAdminRoutes(app: FastifyInstance, web: WebAdmin) {
  /** Query and path validation from the document; a JSON body is checked with `strict`. */
  const signedIn = (method: Method, path: string, action: Action) => {
    const schema = Object.fromEntries(
      Object.entries(routeSchema(path, method)).filter(([part]) => part !== 'body'),
    );
    return {
      url: fastifyPath(path),
      method: method.toUpperCase() as 'GET',
      schema,
      config: { routeClass: 'org-signed-in' as const, action },
    };
  };
  const bare = (path: string) => ({
    url: fastifyPath(path),
    method: 'GET' as const,
    schema: routeSchema(path, 'get'),
    config: { routeClass: 'bare' as const, installMode: 'hosted' as const },
  });
  const param = (request: FastifyRequest, name: string) =>
    (request.params as Record<string, string>)[name] as string;

  // CC1 to CC3 (R-04): the Background jobs tab.
  app.route({
    ...signedIn('get', '/dead-letters', 'admin'),
    handler: async (r) =>
      web.deadLetters(principalOf(r), r.query as { type?: string; cursor?: string; limit: number }),
  });
  app.route({
    ...signedIn('post', '/dead-letters/{deadLetterId}/retry', 'admin'),
    handler: async (r, reply) => {
      await web.retryDeadLetter(principalOf(r), param(r, 'deadLetterId'));
      return reply.code(202).send({});
    },
  });
  app.route({
    ...signedIn('post', '/dead-letters/{deadLetterId}/discard', 'admin'),
    handler: async (r, reply) => {
      const { reason } = strict(discardBody, r.body);
      await web.discardDeadLetter(principalOf(r), param(r, 'deadLetterId'), reason);
      return reply.code(204).send();
    },
  });

  // CC5, CC6, CC12.
  app.route({
    ...signedIn('get', '/directory', 'propose'),
    handler: async (r) => web.directory(principalOf(r), (r.query as { q: string }).q),
  });
  app.route({
    ...signedIn('get', '/users/{userId}/ownership', 'admin'),
    handler: async (r) => web.ownership(principalOf(r), param(r, 'userId')),
  });
  app.route({
    ...signedIn('get', '/invitations', 'admin'),
    handler: async (r) =>
      web.invitations(principalOf(r), r.query as { limit: number; cursor?: string }),
  });

  // CC7: the logo, served sandboxed.
  app.route({
    ...signedIn('get', '/organisation/logo', 'read'),
    handler: async (r, reply) => {
      const logo = await web.currentLogo(principalOf(r));
      return reply.headers(LOGO_HEADERS).type(logo.contentType).send(logo.bytes);
    },
  });
  void app.register(async (scope) => {
    await scope.register(multipart, {
      // Truncate past the limit instead of throwing: the handler answers 413.
      throwFileSizeLimit: false,
      limits: { fileSize: MAX_LOGO_BYTES + 1, files: 1, fields: 0, parts: 1 },
    });
    // Documented as multipart, so the route has no JSON body schema.
    scope.post(
      fastifyPath('/settings/organisation/logo'),
      { config: { routeClass: 'org-signed-in', action: 'admin' } },
      async (r, reply) => {
        const principal = principalOf(r);
        const refuse = new ProblemError('validation-failed', [
          { field: 'file', message: 'Send one file as multipart form data.' },
        ]);
        if (!r.isMultipart()) throw refuse;
        const file = await r.file();
        if (!file) throw refuse;
        const bytes = await file.toBuffer();
        if (file.file.truncated)
          throw new ProblemError('payload-too-large', [
            { field: 'file', message: 'The logo is larger than 512 KB.' },
          ]);
        return reply.code(201).send(await web.uploadLogo(principal, bytes));
      },
    );
  });

  // CC10, CC11: the bare service address of the hosted service, no session.
  app.route({ ...bare('/signup'), handler: async () => web.signupInfo() });
  app.route({
    ...bare('/signup/address-availability'),
    handler: async (r) => web.addressAvailability((r.query as { address: string }).address, r.ip),
  });
}
