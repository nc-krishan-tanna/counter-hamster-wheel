/**
 * W2, BR4.1: a small fixed request to the main model and, if set, the light model, at the same
 * time with 15 seconds each (NFR10.1), so a save or test answers within 20 seconds. Each outcome
 * maps to `ok` or an error code with a fixed message of ours; provider text is never passed on
 * (NFR5.2). The first problem, main before light, is the result.
 */
import { z } from 'zod';
import type { AiGateway } from './complete.ts';
import type { ConfigRow } from './repo.ts';
import type { ConnectionTestResult, TestErrorCode, Tier } from './types.ts';

export const TEST_TIMEOUT_MS = 15_000;
const TEST_PROMPT = 'This is a connection test. Reply with exactly this JSON object: {"ok": true}';
const TEST_SCHEMA = z.object({ ok: z.boolean() });

const MESSAGES: Record<TestErrorCode, string> = {
  'address-not-allowed': 'The endpoint address is not allowed: use a public HTTPS address.',
  unreachable: 'The endpoint could not be reached, or it tried to redirect.',
  'authentication-failed': 'The provider refused the key.',
  'model-not-found': 'The model was not found at this endpoint.',
  'rate-limited': 'The provider is limiting requests; try again later.',
  timeout: 'The model did not answer within 15 seconds.',
  'invalid-output': 'The model answered, but not with the expected JSON.',
  'provider-error': 'The provider returned an error.',
};
const KEY_UNREADABLE = 'The stored key could not be read; enter it again.';

export async function testConnection(
  gateway: AiGateway,
  organisationId: string,
  config: Pick<ConfigRow, 'main' | 'light'>,
  timeoutMs = TEST_TIMEOUT_MS,
): Promise<{ status: 'passing' | 'failing'; result: ConnectionTestResult }> {
  const tiers: [Tier, NonNullable<ConfigRow['light']>][] = [['main', config.main]];
  if (config.light) tiers.push(['light', config.light]);
  const results = await Promise.all(
    tiers.map(async ([tier, choice]): Promise<ConnectionTestResult> => {
      const started = performance.now();
      const outcome = await gateway.probe(
        organisationId,
        choice,
        { prompt: TEST_PROMPT, outputSchema: TEST_SCHEMA },
        AbortSignal.timeout(timeoutMs),
      );
      const durationMs = Math.round(performance.now() - started);
      if (outcome.ok) return { outcome: 'ok', tier, durationMs };
      const code = outcome.fault === 'key-unreadable' ? 'authentication-failed' : outcome.fault;
      const message = outcome.fault === 'key-unreadable' ? KEY_UNREADABLE : MESSAGES[code];
      return { outcome: 'error', tier, code, message, durationMs };
    }),
  );
  const failed = results.find((r) => r.outcome === 'error');
  if (failed) return { status: 'failing', result: failed };
  return {
    status: 'passing',
    result: {
      outcome: 'ok',
      tier: 'main',
      durationMs: Math.max(...results.map((r) => r.durationMs)),
    },
  };
}
