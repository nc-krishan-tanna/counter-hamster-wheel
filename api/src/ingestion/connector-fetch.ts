/**
 * The `fetch` handed to every connector call (security design, Connectors; NFR5.9): a thin U8
 * wrapper around U4's `createGuardedFetch`. It refuses any URL that is not `https:` before the
 * guard runs (the guard also allows `http:`), uses the guard's address check for the install's
 * mode, never follows a redirect, caps the reply (1 MB for listings, 25 MB + 1 byte for a
 * document), and carries the call's deadline. Shared with the worker through
 * `@ce/api/ingestion/connector-fetch`, which is where connectors run.
 */
import type { CallContext, OperationName } from '@ce/connectors/contract';
import {
  createGuardedFetch,
  GuardError,
  type InstallMode,
  type Resolver,
} from '../ai-gateway/index.ts';

export const LISTING_MAX_BYTES = 1024 * 1024;
export const DOCUMENT_MAX_BYTES = 25 * 1024 * 1024 + 1;

/** BR3.9 time limits; push calls get 30 seconds, `listen` its stretch (set by the caller). */
export const CALL_TIMEOUT_MS: Record<OperationName, number> = {
  testConnection: 30_000,
  describeScopes: 30_000,
  listChanges: 60_000,
  fetchDocument: 60_000,
  subscribe: 30_000,
  renew: 30_000,
  unsubscribe: 30_000,
  verifyPush: 2_000,
  listen: 9 * 60_000,
  // U13: the import thread's stretch with no progress before its watchdog stops it.
  readExport: 10 * 60_000,
};

export function createConnectorFetch(o: {
  installMode: InstallMode;
  maxBytes: number;
  signal: AbortSignal;
  resolve?: Resolver;
  /** Test-only trust root. */
  ca?: string;
}): typeof fetch {
  const guarded = createGuardedFetch({
    installMode: o.installMode,
    maxBytes: o.maxBytes,
    ...(o.resolve ? { resolve: o.resolve } : {}),
    ...(o.ca ? { ca: o.ca } : {}),
  });
  return async (input, init = {}) => {
    const href =
      input instanceof Request ? input.url : input instanceof URL ? input.href : String(input);
    let protocol = '';
    try {
      protocol = new URL(href).protocol;
    } catch {
      // Not a URL: refused below like any other non-https address.
    }
    if (protocol !== 'https:') throw new GuardError('address-not-allowed');
    const signal = init.signal ? AbortSignal.any([o.signal, init.signal]) : o.signal;
    return guarded(input, { ...init, signal });
  };
}

/** One call's context: the guarded fetch with the call's size cap and deadline. */
export function callContext(o: {
  installMode: InstallMode;
  call: OperationName;
  timeoutMs?: number;
  resolve?: Resolver;
}): CallContext & { maxBytes: number; timeoutMs: number } {
  const timeoutMs = o.timeoutMs ?? CALL_TIMEOUT_MS[o.call];
  const maxBytes = o.call === 'fetchDocument' ? DOCUMENT_MAX_BYTES : LISTING_MAX_BYTES;
  const signal = AbortSignal.timeout(timeoutMs);
  return {
    fetch: createConnectorFetch({
      installMode: o.installMode,
      maxBytes,
      signal,
      ...(o.resolve ? { resolve: o.resolve } : {}),
    }),
    signal,
    maxBytes,
    timeoutMs,
  };
}

/**
 * Runs one connector call with its context, and abandons it when its deadline passes even if the
 * connector ignores the signal (performance design NFR4.1): the result is then `timeout`.
 */
export async function runCall<T>(
  o: { installMode: InstallMode; call: OperationName; timeoutMs?: number; resolve?: Resolver },
  fn: (ctx: CallContext) => Promise<T>,
): Promise<T> {
  const ctx = callContext(o);
  let onAbort: (() => void) | undefined;
  const deadline = new Promise<never>((_, reject) => {
    onAbort = () =>
      reject(Object.assign(new Error('connector call timed out'), { code: 'timeout' }));
    if (ctx.signal.aborted) onAbort();
    else ctx.signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([fn({ fetch: ctx.fetch, signal: ctx.signal }), deadline]);
  } finally {
    if (onAbort) ctx.signal.removeEventListener('abort', onAbort);
  }
}
