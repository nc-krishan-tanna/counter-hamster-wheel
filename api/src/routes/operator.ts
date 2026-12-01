/**
 * C9, the operator API (U2), under `/operator` at the operator address on the hosted service
 * (`api/openapi/operator.yaml`). Sign-in is password plus authenticator-app code in one step, with
 * the wrong-password and wrong-code limits of the security design. Support reads go through
 * Tenancy's support interface, which logs each read before it is returned (BR7.5).
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { RouteContext } from '../app.ts';
import { DETAILS, ProblemError } from '../domain/errors.ts';
import { padRefusal } from '../identity/index.ts';
import { operatorApiDocument, routeSchema } from '../openapi.ts';
import type { OperatorAuth } from '../tenancy/index.ts';
import { historyView, itemView } from '../views.ts';

export interface OperatorRouteDeps {
  operatorAuth: OperatorAuth;
  /** Wrong-password and wrong-code limits (security design, limits table). */
  limits: {
    locked(email: string): Promise<{ allowed: boolean; retryAfterSeconds: number }>;
    failed(email: string, kind: 'password' | 'totp'): Promise<void>;
  };
  twoFactorEnabled(email: string): Promise<boolean>;
}

const op = (
  method: 'get' | 'post' | 'put' | 'delete',
  path: string,
  routeClass: 'operator' | 'operator-public' = 'operator',
) => ({
  url: `/operator${path.replace(/\{(\w+)\}/g, ':$1')}`,
  method: method.toUpperCase() as 'GET',
  schema: routeSchema(path, method, operatorApiDocument),
  config: { routeClass, installMode: 'hosted' as const },
});

const setCookies = (res: Response) => res.headers.getSetCookie();

export function registerOperatorRoutes(
  app: FastifyInstance,
  ctx: RouteContext,
  deps: OperatorRouteDeps,
) {
  const u2 = ctx.u2;
  const operatorId = (r: FastifyRequest) => {
    if (!r.operatorId) throw new ProblemError('unauthenticated');
    return r.operatorId;
  };
  const refuse = async (reply: FastifyReply, started: number, error: ProblemError) => {
    ctx.metrics.signins.inc({
      method: 'operator',
      outcome: error.code === 'rate-limited' ? 'locked' : 'refused',
    });
    await padRefusal(started);
    throw error;
  };

  app.route({
    ...op('post', '/sign-in', 'operator-public'),
    handler: async (request, reply) => {
      const started = performance.now();
      const { email, password, code } = request.body as {
        email: string;
        password: string;
        code: string;
      };
      const key = email.trim().toLowerCase();
      const lock = await deps.limits.locked(key);
      if (!lock.allowed) {
        ctx.metrics.rateLimited.inc({ limit: 'totp' });
        return refuse(
          reply,
          started,
          Object.assign(new ProblemError('rate-limited'), { retryAfter: lock.retryAfterSeconds }),
        );
      }
      const unauthenticated = new ProblemError('unauthenticated', [], DETAILS.signInRefused);
      // An operator with no enrolled second factor cannot sign in at all (NFR5.7).
      if (!(await deps.twoFactorEnabled(key))) return refuse(reply, started, unauthenticated);
      const headers = new Headers({ host: request.headers.host ?? '' });
      const first = await deps.operatorAuth.api
        .signInEmail({ body: { email: key, password }, headers, asResponse: true })
        .catch(() => new Response(null, { status: 401 }));
      const pending = first.ok
        ? ((await first.clone().json()) as { twoFactorRedirect?: boolean })
        : {};
      if (!first.ok || !pending.twoFactorRedirect) {
        await deps.limits.failed(key, 'password');
        return refuse(reply, started, unauthenticated);
      }
      const cookie = setCookies(first)
        .map((c) => c.split(';')[0])
        .join('; ');
      const second = await deps.operatorAuth.api
        .verifyTOTP({
          body: { code },
          headers: new Headers({ cookie, host: request.headers.host ?? '' }),
          asResponse: true,
        })
        .catch(() => new Response(null, { status: 401 }));
      if (!second.ok) {
        await deps.limits.failed(key, 'totp');
        return refuse(reply, started, unauthenticated);
      }
      ctx.metrics.signins.inc({ method: 'operator', outcome: 'ok' });
      for (const c of setCookies(second)) reply.header('set-cookie', c);
      return { signedIn: true };
    },
  });

  app.route({
    ...op('get', '/organisations'),
    handler: async (r) => {
      operatorId(r);
      return u2.listOrganisations(r.query as { limit: number; cursor?: string; q?: string });
    },
  });

  const suspension = (status: 'active' | 'suspended') => async (r: FastifyRequest) => {
    const { organisationId } = r.params as { organisationId: string };
    const changed = await u2.setSuspension(
      operatorId(r),
      organisationId,
      status,
      (r.body as { reason?: string } | undefined)?.reason ?? '',
    );
    if (changed) ctx.metrics.statusChanges.inc({ to_status: status });
    return { status, changed };
  };
  app.route({
    ...op('put', '/organisations/{organisationId}/suspension'),
    handler: suspension('suspended'),
  });
  app.route({
    ...op('delete', '/organisations/{organisationId}/suspension'),
    handler: suspension('active'),
  });

  app.route({
    ...op('post', '/organisations/{organisationId}/support-sessions'),
    handler: async (r, reply) => {
      const { organisationId } = r.params as { organisationId: string };
      const s = await u2.openSupportSession(
        operatorId(r),
        organisationId,
        (r.body as { reason?: string } | undefined)?.reason ?? '',
      );
      ctx.metrics.supportSessionsOpened.inc({ organisation_id: organisationId });
      return reply.code(201).send({
        supportSessionId: s.supportSessionId,
        openedAt: s.openedAt,
        expiresAt: s.expiresAt,
      });
    },
  });

  const supportRead = async <T>(
    r: FastifyRequest,
    subjectRef: string,
    read: Parameters<typeof u2.supportRead>[3],
  ) => {
    const { supportSessionId } = r.params as { supportSessionId: string };
    const result = (await u2.supportRead(operatorId(r), supportSessionId, subjectRef, read)) as T;
    ctx.metrics.supportReads.inc({ organisation_id: r.supportOrganisationId ?? 'unknown' });
    return result;
  };

  app.route({
    ...op('get', '/support-sessions/{supportSessionId}/items'),
    handler: async (r) => {
      const { q } = r.query as { q: string };
      // The search text is never logged: it can quote content (NFR6.1).
      return supportRead(r, 'search', async (p) => {
        r.supportOrganisationId = p.organisationId;
        return { results: await ctx.knowledge.searchKnowledge(p, q, { limit: 20 }) };
      });
    },
  });

  app.route({
    ...op('get', '/support-sessions/{supportSessionId}/items/{itemId}'),
    handler: async (r) => {
      const { itemId } = r.params as { itemId: string };
      return supportRead(r, `item:${itemId}`, async (p) => {
        r.supportOrganisationId = p.organisationId;
        return itemView(await ctx.knowledge.readItem(p, itemId));
      });
    },
  });

  app.route({
    ...op('get', '/support-sessions/{supportSessionId}/items/{itemId}/versions'),
    handler: async (r) => {
      const { itemId } = r.params as { itemId: string };
      return supportRead(r, `history:${itemId}`, async (p) => {
        r.supportOrganisationId = p.organisationId;
        return {
          versions: (await ctx.knowledge.itemVersions(p, itemId)).versions.map((v) =>
            historyView(v, {}),
          ),
        };
      });
    },
  });
}

declare module 'fastify' {
  interface FastifyRequest {
    supportOrganisationId?: string;
  }
}
