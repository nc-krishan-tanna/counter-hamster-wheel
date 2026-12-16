/**
 * C5 `complete` (W3; BR3.1 to BR3.7, BR2.2, BR2.3): the organisation comes from the request or
 * job context the gateway is bound to, never from the call's input. Settings are read under
 * row-level security; a per-organisation slot is taken; one abort signal of at most 30 seconds
 * covers resolve, connect and reply; the key is opened for this call only; the multi-provider SDK
 * runs with retries off through the guarded fetch; the outcome is one of ok, invalid-output or
 * unavailable, logged and measured as metadata only.
 */
import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createMistral } from '@ai-sdk/mistral';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import {
  APICallError,
  generateText,
  JSONParseError,
  jsonSchema,
  NoObjectGeneratedError,
  Output,
  TypeValidationError,
  type LanguageModel,
} from 'ai';
import { Registry } from 'prom-client';
import type { ZodType } from 'zod';
import type { AiProvider } from '@ce/db/schema';
import type { Db } from '../db/pool.ts';
import { withOrganisation } from '../db/with-organisation.ts';
import type { InstallMode, Resolver } from './address-guard.ts';
import { createGuardedFetch, GuardError } from './guarded-fetch.ts';
import {
  ASK_CALLS_PER_ORGANISATION,
  createCallSlots,
  EXTRACTION_CALLS_PER_ORGANISATION,
  type CallSlots,
} from './limits.ts';
import { createAiMetrics } from './metrics.ts';
import { getConfig, getSealedCredential, markNeedsReentry, type ChoiceRow } from './repo.ts';
import { openKey, type Keyring } from './seal.ts';
import type { ModelResult, Task, Tier, UnavailableReason } from './types.ts';

export const MAX_TIMEOUT_MS = 30_000;
export const MAX_OUTPUT_TOKENS = 4_000;
const LIGHT_TASKS: readonly Task[] = ['summarise', 'draft', 'search-terms'];

export interface GatewayDeps {
  db: Db;
  installMode: InstallMode;
  /** From `AI_KEY_ENCRYPTION_KEYS`; `installConfig` requires it, so only U1-only callers lack it. */
  keyring?: Keyring;
  resolve?: Resolver;
  /** Test-only: base addresses for the hosted providers (the stub provider). */
  providerBaseURL?: Partial<Record<AiProvider, string>>;
  /** Test-only trust root for the guarded fetch. */
  ca?: string;
  registry?: Registry;
  /** One structured line per call and per settings change (metadata only). */
  log?: (line: Record<string, unknown>) => void;
  slots?: CallSlots;
}

export interface CompleteInput<T = unknown> {
  task: Task;
  prompt: string;
  /** Checked against the reply (BR3.5). */
  outputSchema?: ZodType<T>;
  /**
   * The worker's path (security design, Output schemas across the internal route): sent to the
   * provider as the structured-output request; the shape is checked by the worker's client.
   */
  outputJsonSchema?: Record<string, unknown>;
  timeoutMs?: number;
  maxOutputTokens?: number;
  /**
   * U14 (performance design, AI call slots for answers): `ask` runs in its own pool of 6 slots per
   * organisation, so assessments and summaries never take the slots people's questions need; a
   * full pool is unavailable/busy at once. Without it, the shared pool of 4.
   * U9 (scalability design SD1): `extraction` takes one of its own 2 slots and a shared slot, so
   * extraction never holds more than 2 of the 4; either pool full is unavailable/busy at once.
   */
  pool?: 'ask' | 'extraction';
}

/** BR3.6: the caller's limit when between 1 and 30 seconds, otherwise 30 seconds. */
export const effectiveTimeoutMs = (ms: number | undefined) =>
  ms !== undefined && ms >= 1_000 && ms <= MAX_TIMEOUT_MS ? ms : MAX_TIMEOUT_MS;

export const tierFor = (task: Task, hasLight: boolean): Tier =>
  hasLight && LIGHT_TASKS.includes(task) ? 'light' : 'main';

/** What went wrong, in the connection test's codes (BR4.1); calls map these to reasons. */
export type Fault =
  | 'address-not-allowed'
  | 'unreachable'
  | 'authentication-failed'
  | 'model-not-found'
  | 'rate-limited'
  | 'timeout'
  | 'invalid-output'
  | 'provider-error';

function causes(error: unknown): unknown[] {
  const out: unknown[] = [];
  const seen = new Set<unknown>();
  let at: unknown = error;
  while (at && typeof at === 'object' && !seen.has(at)) {
    seen.add(at);
    out.push(at);
    const e = at as { cause?: unknown; lastError?: unknown };
    at = e.lastError ?? e.cause;
  }
  return out;
}

export function faultOf(error: unknown, signal?: AbortSignal): Fault {
  if (signal?.aborted) return 'timeout';
  const chain = causes(error);
  const guard = chain.find((e): e is GuardError => e instanceof GuardError);
  if (guard)
    return guard.kind === 'address-not-allowed'
      ? 'address-not-allowed'
      : guard.kind === 'oversize'
        ? 'invalid-output'
        : 'unreachable';
  for (const e of chain) {
    const name = (e as Error).name;
    if (name === 'AbortError' || name === 'TimeoutError') return 'timeout';
    if (
      NoObjectGeneratedError.isInstance(e) ||
      JSONParseError.isInstance(e) ||
      TypeValidationError.isInstance(e)
    )
      return 'invalid-output';
    if (APICallError.isInstance(e)) {
      const status = e.statusCode;
      if (status === undefined) return 'unreachable';
      if (status === 401 || status === 403) return 'authentication-failed';
      if (status === 404) return 'model-not-found';
      // 529 is Anthropic's "overloaded".
      if (status === 429 || status === 529) return 'rate-limited';
      return 'provider-error';
    }
  }
  return 'provider-error';
}

export function reasonFor(fault: Fault): UnavailableReason {
  if (fault === 'timeout' || fault === 'rate-limited') return fault;
  if (fault === 'address-not-allowed' || fault === 'unreachable') return 'connection';
  return 'provider-error';
}

/** Validation errors only, never the reply (BR3.5, NFR5.2). */
export function invalidDetail(error: unknown): string {
  const chain = causes(error);
  if (chain.some((e) => e instanceof GuardError && e.kind === 'oversize'))
    return 'The reply was larger than 1 MB.';
  const issues = chain
    .map((e) => (e as { issues?: unknown }).issues)
    .find((i): i is { path?: PropertyKey[] }[] => Array.isArray(i));
  if (issues) {
    const paths = [...new Set(issues.map((i) => (i.path ?? []).map(String).join('.') || '(root)'))];
    return `The reply does not match the schema at: ${paths.join(', ')}.`;
  }
  return 'The reply was not valid JSON for the schema.';
}

export function createAiGateway(deps: GatewayDeps) {
  const metrics = createAiMetrics(deps.registry ?? new Registry());
  const slots = deps.slots ?? createCallSlots();
  const askSlots = createCallSlots(ASK_CALLS_PER_ORGANISATION);
  const extractionSlots = createCallSlots(EXTRACTION_CALLS_PER_ORGANISATION);
  const log = deps.log ?? (() => undefined);
  const providerFetch = createGuardedFetch({
    installMode: deps.installMode,
    checkAddress: false,
    ...(deps.resolve ? { resolve: deps.resolve } : {}),
    ...(deps.ca ? { ca: deps.ca } : {}),
  });
  const endpointFetch = createGuardedFetch({
    installMode: deps.installMode,
    ...(deps.resolve ? { resolve: deps.resolve } : {}),
    ...(deps.ca ? { ca: deps.ca } : {}),
  });

  /**
   * Opens a choice's key for one call (BR2.2). `unlisted` marks nothing (another copy may be
   * mid-rollout); a listed version that fails marks only that credential (BR2.3, R-02).
   */
  async function openChoiceKey(
    organisationId: string,
    choice: ChoiceRow,
  ): Promise<{ ok: true; key?: string } | { ok: false }> {
    const credentialId = choice.credentialId;
    if (!credentialId) return choice.connection === 'provider' ? { ok: false } : { ok: true };
    if (!deps.keyring) return { ok: false };
    const sealed = await withOrganisation(deps.db, organisationId, (trx) =>
      getSealedCredential(trx, credentialId),
    );
    if (!sealed) return { ok: false };
    const opened = openKey(deps.keyring, sealed, { organisationId, credentialId: sealed.id });
    if (opened.ok) return { ok: true, key: opened.key };
    if (opened.reason === 'failed')
      await withOrganisation(deps.db, organisationId, (trx) => markNeedsReentry(trx, sealed.id));
    return { ok: false };
  }

  function modelFor(choice: ChoiceRow, apiKey: string | undefined): LanguageModel {
    if (choice.connection === 'openai-compatible')
      return createOpenAICompatible({
        name: 'endpoint',
        baseURL: choice.endpoint ?? '',
        ...(apiKey ? { apiKey } : {}),
        fetch: endpointFetch,
        supportsStructuredOutputs: true,
      })(choice.model);
    const base = choice.provider ? deps.providerBaseURL?.[choice.provider] : undefined;
    const settings = {
      apiKey: apiKey ?? '',
      fetch: providerFetch,
      ...(base ? { baseURL: base } : {}),
    };
    switch (choice.provider) {
      case 'anthropic':
        return createAnthropic(settings)(choice.model);
      case 'openai':
        return createOpenAI(settings)(choice.model);
      case 'google':
        return createGoogleGenerativeAI(settings)(choice.model);
      case 'mistral':
        return createMistral(settings)(choice.model);
      default:
        throw new Error('unknown provider');
    }
  }

  /** One request to one model; throws on any failure (mapped by `faultOf`). */
  async function generate(
    choice: ChoiceRow,
    apiKey: string | undefined,
    input: Pick<CompleteInput, 'prompt' | 'outputSchema' | 'outputJsonSchema' | 'maxOutputTokens'>,
    signal: AbortSignal,
  ) {
    const schema =
      input.outputSchema ?? (input.outputJsonSchema && jsonSchema(input.outputJsonSchema));
    const result = await generateText({
      model: modelFor(choice, apiKey),
      prompt: input.prompt,
      maxRetries: 0,
      abortSignal: signal,
      maxOutputTokens: Math.min(input.maxOutputTokens ?? MAX_OUTPUT_TOKENS, MAX_OUTPUT_TOKENS),
      // Warnings go nowhere: they are not needed and the SDK's logger is not ours.
      onWarning: () => undefined,
      ...(schema ? { output: Output.object({ schema }) } : {}),
    });
    const usage = {
      ...(typeof result.usage.inputTokens === 'number'
        ? { inputTokens: result.usage.inputTokens }
        : {}),
      ...(typeof result.usage.outputTokens === 'number'
        ? { outputTokens: result.usage.outputTokens }
        : {}),
    };
    return { output: schema ? (result.output as unknown) : result.text, usage };
  }

  function record(
    line: Record<string, unknown> & { task: Task; tier: Tier | ''; outcome: string },
    reason: string,
    started: number,
  ) {
    const seconds = (performance.now() - started) / 1000;
    metrics.calls.inc({ task: line.task, outcome: line.outcome, reason });
    metrics.duration.observe({ task: line.task, tier: line.tier, outcome: line.outcome }, seconds);
    log({ msg: 'ai call', ...line, ...(reason ? { reason } : {}), ms: Math.round(seconds * 1000) });
  }

  async function complete<T>(
    organisationId: string,
    input: CompleteInput<T>,
  ): Promise<ModelResult<T>> {
    const started = performance.now();
    const base = { organisationId, task: input.task };
    const config = await withOrganisation(deps.db, organisationId, (trx) => getConfig(trx), {
      readOnly: true,
    });
    if (!config) {
      record({ ...base, tier: '', outcome: 'unavailable' }, 'not-configured', started);
      return { status: 'unavailable', reason: 'not-configured' };
    }
    const tier = tierFor(input.task, config.light !== null);
    const choice = tier === 'light' && config.light ? config.light : config.main;
    const meta = {
      ...base,
      tier,
      connection: choice.connection,
      ...(choice.provider ? { provider: choice.provider } : {}),
      model: choice.model,
    };
    const unavailable = (reason: UnavailableReason): ModelResult<T> => {
      record({ ...meta, outcome: 'unavailable' }, reason, started);
      return { status: 'unavailable', reason };
    };

    const call = async (): Promise<ModelResult<T>> => {
      const signal = AbortSignal.timeout(effectiveTimeoutMs(input.timeoutMs));
      const key = await openChoiceKey(organisationId, choice);
      if (!key.ok) return unavailable('not-configured');
      try {
        const { output, usage } = await generate(choice, key.key, input, signal);
        record({ ...meta, outcome: 'ok', ...usage }, '', started);
        return {
          status: 'ok',
          output: output as T,
          ...(Object.keys(usage).length > 0 ? { usage } : {}),
        };
      } catch (error) {
        const fault = faultOf(error, signal);
        if (fault === 'invalid-output') {
          record({ ...meta, outcome: 'invalid-output' }, '', started);
          return { status: 'invalid-output', detail: invalidDetail(error) };
        }
        return unavailable(reasonFor(fault));
      }
    };
    const ran =
      input.pool === 'ask'
        ? await askSlots.run(organisationId, call)
        : input.pool === 'extraction'
          ? await extractionSlots.run(organisationId, async () => {
              const inner = await slots.run(organisationId, call);
              return typeof inner === 'symbol' ? undefined : inner;
            })
          : await slots.run(organisationId, call);
    if (ran !== undefined && typeof ran !== 'symbol') return ran;
    return unavailable(input.pool ? 'busy' : 'rate-limited');
  }

  return {
    /** The C5 interface for one organisation: the request's or the job's, never an argument. */
    forOrganisation(organisationId: string) {
      return {
        complete: <T = unknown>(input: CompleteInput<T>) => complete(organisationId, input),
      };
    },
    /** For the connection test: one request to one choice, with its own signal. */
    async probe(
      organisationId: string,
      choice: ChoiceRow,
      input: Pick<CompleteInput, 'prompt' | 'outputSchema'>,
      signal: AbortSignal,
    ): Promise<{ ok: true } | { ok: false; fault: Fault | 'key-unreadable'; detail?: string }> {
      const key = await openChoiceKey(organisationId, choice);
      if (!key.ok) return { ok: false, fault: 'key-unreadable' };
      try {
        await generate(choice, key.key, input, signal);
        return { ok: true };
      } catch (error) {
        const fault = faultOf(error, signal);
        return fault === 'invalid-output'
          ? { ok: false, fault, detail: invalidDetail(error) }
          : { ok: false, fault };
      }
    },
    log,
  };
}

export type AiGateway = ReturnType<typeof createAiGateway>;
