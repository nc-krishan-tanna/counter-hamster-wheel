/**
 * The worker's C5 client (W4, BR3.8; security design, Module and boundary): the same `complete`
 * as inside api, run by api through its internal route with the worker's system credential and
 * the job's organisation. The worker holds no provider key and opens no provider connection.
 * A zod output schema travels as JSON Schema (`z.toJSONSchema`); the reply is checked here against
 * the original zod schema. api unreachable, or silent for 35 seconds, is `unavailable/connection`
 * and the job defers without counting an attempt (C3 `ai_unavailable`).
 */
import { z, type ZodType } from 'zod';
import type { ModelResult, Task } from '@ce/api/ai-gateway/index';

/** api's 30-second call limit plus time to answer, so a full-length call returns its own result. */
export const API_WAIT_MS = 35_000;

export interface ClientCompleteInput<T> {
  task: Task;
  prompt: string;
  outputSchema?: ZodType<T>;
  timeoutMs?: number;
  maxOutputTokens?: number;
  /** U9 (SD1): extraction's own pool in api; a full pool answers unavailable/busy. */
  pool?: 'extraction';
}

/** What api's route may answer (C5 Result); anything else is treated as api not answering. */
const RESULT = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('ok'),
    output: z.unknown(),
    usage: z
      .object({ inputTokens: z.number().optional(), outputTokens: z.number().optional() })
      .optional(),
  }),
  z.object({ status: z.literal('invalid-output'), detail: z.string() }),
  z.object({
    status: z.literal('unavailable'),
    reason: z.enum([
      'not-configured',
      'timeout',
      'connection',
      'rate-limited',
      'provider-error',
      'busy',
    ]),
  }),
]);

const CONNECTION = { status: 'unavailable', reason: 'connection' } as const;

export function createAiGatewayClient(o: { apiUrl: string; systemToken: string; waitMs?: number }) {
  async function complete<T>(
    organisationId: string,
    input: ClientCompleteInput<T>,
  ): Promise<ModelResult<T>> {
    const { outputSchema, ...rest } = input;
    let body: unknown;
    try {
      const res = await fetch(`${o.apiUrl}/internal/ai/complete`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${o.systemToken}`,
          'x-organisation-id': organisationId,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          ...rest,
          ...(outputSchema ? { outputJsonSchema: z.toJSONSchema(outputSchema) } : {}),
        }),
        signal: AbortSignal.timeout(o.waitMs ?? API_WAIT_MS),
      });
      if (res.status !== 200) return CONNECTION;
      body = await res.json();
    } catch {
      return CONNECTION;
    }
    const parsed = RESULT.safeParse(body);
    if (!parsed.success) return CONNECTION;
    const result = parsed.data;
    if (result.status !== 'ok' || !outputSchema) return result as ModelResult<T>;
    const checked = outputSchema.safeParse(result.output);
    if (!checked.success) {
      // Issue paths only, never the reply (BR3.5).
      const paths = [
        ...new Set(checked.error.issues.map((i) => i.path.map(String).join('.') || '(root)')),
      ];
      return {
        status: 'invalid-output',
        detail: `The reply does not match the schema at: ${paths.join(', ')}.`,
      };
    }
    return { ...result, output: checked.data };
  }

  return {
    /** The C5 interface for one job's organisation. */
    forOrganisation(organisationId: string) {
      return {
        complete: <T = unknown>(input: ClientCompleteInput<T>) => complete(organisationId, input),
      };
    },
  };
}

export type AiGatewayClient = ReturnType<typeof createAiGatewayClient>;
