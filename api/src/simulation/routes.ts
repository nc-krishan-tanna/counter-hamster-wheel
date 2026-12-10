/**
 * U17's routes (C1 `simulation`; security design, Access and Limits): all three for a Contributor
 * or above who is a person, bodies at most 256 KB, validated against `api/openapi/v1.yaml` for
 * shape and by the service for the fields it names. Creating a sandbox shares the preview limit of
 * `POST /assessments` (30 a minute per organisation); a scenario has 10. The organisation and the
 * actor come from the signed-in principal, never from the body.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Principal } from '../access/principal.ts';
import { hitLimit, LIMITS as RATE_LIMITS, type LimitRule } from '../access/rate-limits.ts';
import type { Db } from '../db/pool.ts';
import { notFound, ProblemError } from '../domain/errors.ts';
import { fastifyPath, routeSchema } from '../openapi.ts';
import { proposalView } from '../views.ts';
import type { Simulation } from './service.ts';
import { SIM_LIMITS, type SandboxSession } from './types.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function principalOf(request: FastifyRequest): Principal {
  if (!request.principal) throw new ProblemError('unauthenticated');
  return request.principal;
}

/** The sandbox as the C1 shape: the creator's id stays inside. */
const sessionView = (s: SandboxSession) => ({
  sandboxId: s.sandboxId,
  actorRole: s.actorRole,
  changes: s.changes,
  assessment: s.assessment,
  createdAt: s.createdAt,
  lastUsedAt: s.lastUsedAt,
  expiresAt: s.expiresAt,
});

export function registerSimulationRoutes(
  app: FastifyInstance,
  deps: { db: Db; simulation: Simulation },
) {
  const route = (method: 'post', path: string) => ({
    url: fastifyPath(path),
    method: method.toUpperCase() as 'POST',
    schema: routeSchema(path, method),
    config: { routeClass: 'org-signed-in' as const, action: 'propose' as const },
    bodyLimit: SIM_LIMITS.bodyBytes,
  });
  const limit = async (rule: LimitRule, principal: Principal) => {
    const hit = await hitLimit(deps.db, rule, principal.organisationId);
    if (hit.allowed) return;
    const refused = new ProblemError('rate-limited');
    refused.retryAfter = hit.retryAfterSeconds;
    throw refused;
  };
  /** An id that cannot be one is the same 404 as one that is not there. */
  const sandboxIdOf = (request: FastifyRequest) => {
    const { sandboxId } = request.params as { sandboxId: string };
    if (!UUID.test(sandboxId)) throw notFound();
    return sandboxId;
  };

  app.route({
    ...route('post', '/sandboxes'),
    handler: async (r, reply) => {
      const principal = principalOf(r);
      await limit(RATE_LIMITS.assessmentPreview, principal);
      return reply
        .code(201)
        .send(sessionView(await deps.simulation.createSandbox(principal, r.body)));
    },
  });
  app.route({
    ...route('post', '/sandboxes/{sandboxId}/scenarios'),
    handler: async (r) => {
      const principal = principalOf(r);
      const sandboxId = sandboxIdOf(r);
      await limit(RATE_LIMITS.scenarioRun, principal);
      return deps.simulation.runScenario(principal, sandboxId, r.body);
    },
  });
  app.route({
    ...route('post', '/sandboxes/{sandboxId}/draft'),
    handler: async (r, reply) => {
      const out = await deps.simulation.convertSandbox(
        principalOf(r),
        sandboxIdOf(r),
        r.body,
        r.headers['idempotency-key'] as string,
      );
      return reply.code(201).send({
        proposals: out.proposals.map((p) => proposalView(p)),
        ...(out.assessment ? { assessment: out.assessment } : {}),
      });
    },
  });
}
