/** C5 shapes (entities.md ModelCall, ModelResult, ConnectionTestResult; contract C5). */

export const TASKS = [
  'extract',
  'answer',
  'summarise',
  'contradiction',
  'scenario',
  'draft',
  // U14 (C5 additive): turns a question into search words, on the light tier.
  'search-terms',
] as const;
export type Task = (typeof TASKS)[number];
export type Tier = 'main' | 'light';

export const UNAVAILABLE_REASONS = [
  'not-configured',
  'timeout',
  'connection',
  'rate-limited',
  'provider-error',
  // U14 (C5 additive): the `ask` pool has no free slot.
  'busy',
] as const;
export type UnavailableReason = (typeof UNAVAILABLE_REASONS)[number];

export interface Usage {
  inputTokens?: number;
  outputTokens?: number;
}

/** C5 Result: every call ends in exactly one of these (BR3.4). */
export type ModelResult<T = unknown> =
  | { status: 'ok'; output: T; usage?: Usage }
  | { status: 'invalid-output'; detail: string }
  | { status: 'unavailable'; reason: UnavailableReason };

export const TEST_ERROR_CODES = [
  'address-not-allowed',
  'unreachable',
  'authentication-failed',
  'model-not-found',
  'rate-limited',
  'timeout',
  'invalid-output',
  'provider-error',
] as const;
export type TestErrorCode = (typeof TEST_ERROR_CODES)[number];

export type ConnectionTestResult =
  | { outcome: 'ok'; tier: Tier; durationMs: number }
  | { outcome: 'error'; tier: Tier; code: TestErrorCode; message: string; durationMs: number };
