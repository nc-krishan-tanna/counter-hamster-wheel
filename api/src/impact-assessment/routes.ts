/**
 * U5's routes (C1; security design, Access and Limits): `POST /assessments` for Contributors and
 * above, 30 a minute per organisation, body at most 256 KB; `GET`/`PUT /settings/risk` for Admins.
 * Bodies are validated against `api/openapi/v1.yaml`. The organisation and the actor's role come
 * from the signed-in principal, never from the body (BR2.6, BR6.1).
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Principal } from '../access/principal.ts';
import { hitLimit, LIMITS as RATE_LIMITS } from '../access/rate-limits.ts';
import type { Db } from '../db/pool.ts';
import { ProblemError } from '../domain/errors.ts';
import { fastifyPath, routeSchema } from '../openapi.ts';
import type { ImpactAssessment } from './assess.ts';
import type { RiskSettingsService } from './settings.ts';
import { LIMITS, type ActorRole, type AssessmentRequest, type ProposedChange } from './types.ts';

function principalOf(request: FastifyRequest): Principal {
  if (!request.principal) throw new ProblemError('unauthenticated');
  return request.principal;
}

/** A preview is a draft assessment as the signed-in principal; anything else in the body is ignored. */
export function previewRequest(principal: Principal, body: unknown): AssessmentRequest {
  const { changes } = body as { changes: ProposedChange[] };
  return {
    organisationId: principal.organisationId,
    subject: 'draft',
    actorRole: principal.role.toLowerCase() as ActorRole,
    changes,
  };
}

export function registerImpactAssessmentRoutes(
  app: FastifyInstance,
  deps: { db: Db; assessment: ImpactAssessment; riskSettings: RiskSettingsService },
) {
  const route = (method: 'get' | 'put' | 'post', path: string, action: 'propose' | 'admin') => ({
    url: fastifyPath(path),
    method: method.toUpperCase() as 'GET',
    schema: routeSchema(path, method),
    config: { routeClass: 'org-signed-in' as const, action },
  });

  app.route({
    ...route('post', '/assessments', 'propose'),
    bodyLimit: LIMITS.bodyBytes,
    handler: async (r) => {
      const principal = principalOf(r);
      const limit = await hitLimit(
        deps.db,
        RATE_LIMITS.assessmentPreview,
        principal.organisationId,
      );
      if (!limit.allowed) {
        const refused = new ProblemError('rate-limited');
        refused.retryAfter = limit.retryAfterSeconds;
        throw refused;
      }
      return deps.assessment.assess(previewRequest(principal, r.body));
    },
  });
  app.route({
    ...route('get', '/settings/risk', 'admin'),
    handler: async (r) => deps.riskSettings.read(principalOf(r)),
  });
  app.route({
    ...route('put', '/settings/risk', 'admin'),
    handler: async (r) => deps.riskSettings.save(principalOf(r), r.body),
  });
}
