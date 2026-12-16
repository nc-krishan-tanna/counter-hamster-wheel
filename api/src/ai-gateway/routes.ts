/**
 * U4's routes (C1; security design, Access): the Admin-only `/settings/ai-model` routes, validated
 * against `api/openapi/v1.yaml`, and the worker's `POST /internal/ai/complete` (route class
 * `internal`: internal address, worker credential, organisation from `X-Organisation-Id`).
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Principal } from '../access/principal.ts';
import { ProblemError } from '../domain/errors.ts';
import { fastifyPath, routeSchema } from '../openapi.ts';
import { MAX_OUTPUT_TOKENS, type AiGateway } from './complete.ts';
import type { ModelSettings, SaveInput } from './settings.ts';
import { TASKS, type Task } from './types.ts';

/** Security design, Output schemas across the internal route. */
export const MAX_JSON_SCHEMA_BYTES = 64 * 1024;

const INTERNAL_BODY = {
  type: 'object',
  additionalProperties: false,
  required: ['task', 'prompt'],
  properties: {
    task: { type: 'string', enum: [...TASKS] },
    prompt: { type: 'string', minLength: 1, maxLength: 500_000 },
    outputJsonSchema: { type: 'object' },
    timeoutMs: { type: 'integer', minimum: 1 },
    maxOutputTokens: { type: 'integer', minimum: 1, maximum: MAX_OUTPUT_TOKENS },
    // U9 (SD1): the worker's extraction calls run in their own pool.
    pool: { type: 'string', enum: ['extraction'] },
  },
} as const;

interface InternalBody {
  task: Task;
  prompt: string;
  outputJsonSchema?: Record<string, unknown>;
  pool?: 'extraction';
  timeoutMs?: number;
  maxOutputTokens?: number;
}

function principalOf(request: FastifyRequest): Principal {
  if (!request.principal) throw new ProblemError('unauthenticated');
  return request.principal;
}

export function registerAiGatewayRoutes(
  app: FastifyInstance,
  ai: { gateway: AiGateway; settings: ModelSettings },
) {
  const adminRoute = (method: 'get' | 'put' | 'delete' | 'post', path: string) => ({
    url: fastifyPath(path),
    method: method.toUpperCase() as 'GET',
    schema: routeSchema(path, method),
    config: { routeClass: 'org-signed-in' as const, action: 'admin' as const },
  });

  app.route({
    ...adminRoute('get', '/settings/ai-model'),
    handler: async (r) => ai.settings.read(principalOf(r)),
  });
  app.route({
    ...adminRoute('put', '/settings/ai-model'),
    handler: async (r) => ai.settings.save(principalOf(r), r.body as SaveInput),
  });
  app.route({
    ...adminRoute('delete', '/settings/ai-model'),
    handler: async (r, reply) => {
      await ai.settings.remove(principalOf(r));
      return reply.code(204).send();
    },
  });
  app.route({
    ...adminRoute('post', '/settings/ai-model/test'),
    handler: async (r) => ai.settings.test(principalOf(r)),
  });

  // W4: the worker's model calls run here; keys never leave api (BR3.8, NFR14.3).
  app.route({
    url: '/internal/ai/complete',
    method: 'POST',
    schema: { body: INTERNAL_BODY },
    config: { routeClass: 'internal' },
    handler: async (r) => {
      const organisationId = r.organisation?.organisationId;
      if (!organisationId) throw new ProblemError('not-found');
      const body = r.body as InternalBody;
      if (body.outputJsonSchema) {
        const field = (message: string) =>
          new ProblemError('validation-failed', [{ field: 'outputJsonSchema', message }]);
        if (Buffer.byteLength(JSON.stringify(body.outputJsonSchema)) > MAX_JSON_SCHEMA_BYTES)
          throw field('At most 64 KB.');
        if (body.outputJsonSchema.type !== 'object') throw field('Must be an object schema.');
      }
      return ai.gateway.forOrganisation(organisationId).complete(body);
    },
  });
}
