/**
 * Calls to the api on the page's own origin (Caddy routes /v1 and /api/auth), so no CORS is ever
 * needed. Errors arrive as C1 problem details. U19 extends U1's client (frontend components,
 * ApiClient): PUT, PATCH and DELETE, If-Match, multipart, and the shared answers:
 * - `unauthenticated`: the session-ended banner; the request waits and is repeated once (WF2).
 * - `organisation-suspended`: the suspended notice replaces the screen (WF9).
 * - `rate-limited`: the caller gets `retryAfter` and shows "Try again shortly".
 */
import { logProblem } from './log.ts';
import { appStatus, waitForSession } from './session.ts';

export { authClient } from './session.ts';

export interface FieldError {
  field: string;
  message: string;
}

export class ApiProblem extends Error {
  readonly status: number;
  readonly code: string;
  readonly errors: FieldError[];
  /** Seconds, from Retry-After on a 429. */
  readonly retryAfter: number | undefined;
  constructor(status: number, code: string, errors: FieldError[] = [], retryAfter?: number) {
    super(code);
    this.status = status;
    this.code = code;
    this.errors = errors;
    this.retryAfter = retryAfter;
  }
}

export interface Options {
  headers?: Record<string, string>;
  /** The ETag the screen saw, sent as If-Match. */
  ifMatch?: string;
}

async function once<T>(method: string, path: string, body: unknown, o: Options) {
  const form = body instanceof FormData;
  let response: Response;
  try {
    response = await fetch(`/v1${path}`, {
      method,
      credentials: 'same-origin',
      headers: {
        ...(body !== undefined && !form ? { 'content-type': 'application/json' } : {}),
        ...(o.ifMatch ? { 'if-match': o.ifMatch } : {}),
        ...o.headers,
      },
      ...(body !== undefined ? { body: form ? body : JSON.stringify(body) } : {}),
    });
  } catch {
    throw new ApiProblem(0, 'network');
  }
  const data = response.status === 204 ? undefined : await response.json().catch(() => undefined);
  if (!response.ok) {
    const p = (data ?? {}) as { code?: string; errors?: FieldError[] };
    const retry = Number(response.headers.get('retry-after'));
    // Server faults are logged so a report can quote the request id; refusals are not.
    if (response.status >= 500)
      logProblem(p.code ?? 'internal', response.headers.get('x-request-id'));
    throw new ApiProblem(
      response.status,
      p.code ?? 'internal',
      p.errors ?? [],
      Number.isFinite(retry) && retry > 0 ? retry : undefined,
    );
  }
  return { data: data as T, etag: response.headers.get('etag') ?? '' };
}

async function call<T>(method: string, path: string, body?: unknown, o: Options = {}) {
  try {
    return await once<T>(method, path, body, o);
  } catch (error) {
    if (!(error instanceof ApiProblem)) throw error;
    if (error.code === 'organisation-suspended') appStatus.markSuspended();
    if (error.code !== 'unauthenticated') throw error;
    // Keep everything on screen; repeat the request once when the person is back (WF2 step 4).
    await waitForSession();
    return once<T>(method, path, body, o);
  }
}

export const api = {
  get: <T>(path: string, o?: Options) => call<T>('GET', path, undefined, o),
  post: <T>(path: string, body?: unknown, o?: Options | Record<string, string>) =>
    call<T>('POST', path, body, asOptions(o)),
  put: <T>(path: string, body: unknown, o?: Options) => call<T>('PUT', path, body, o),
  patch: <T>(path: string, body: unknown, o?: Options) => call<T>('PATCH', path, body, o),
  delete: <T = undefined>(path: string, o?: Options) => call<T>('DELETE', path, undefined, o),
};

/** U1's pages pass plain headers as the third argument of `post`. */
function asOptions(o: Options | Record<string, string> | undefined): Options {
  if (!o) return {};
  return 'headers' in o || 'ifMatch' in o
    ? (o as Options)
    : { headers: o as Record<string, string> };
}

/** A query string from the defined values only. */
export function query(values: Record<string, string | number | boolean | undefined | null>) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(values))
    if (v !== undefined && v !== null && v !== '') q.set(k, String(v));
  const s = q.toString();
  return s ? `?${s}` : '';
}
