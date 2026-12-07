/**
 * Google refusals to C4 codes (BR6.1) and every message U10 throws (BR1.3, NFR6.4): fixed strings,
 * or templates that take only codes, scope ids, endpoint names and Google ids. A Google error body
 * is read only for its `reason` or OAuth `error` field and then dropped.
 */
import { ConnectorError } from '../contract.ts';
import { READ_ONLY_SCOPES } from './manifest.ts';

export const MESSAGES = {
  badKey: 'the key file is not a Google service account key',
  badEmail: 'the admin email is not valid',
  delegation: `domain-wide delegation is not allowed for these scopes: ${READ_ONLY_SCOPES.join(', ')}`,
  unknownSubject: 'Google does not know the admin email, or it is not in this Workspace',
  keyRefused: 'the service account key was refused or deleted',
  notSuperAdmin: 'the admin email is not a Workspace super admin',
  timeout: 'the call to Google ran past its time limit',
  unreachable: (scopeId: string) => `a chosen scope is no longer reachable: ${scopeId}`,
  tooManyFeeds: 'the chosen folders have more than 40 owners and shared drives; choose fewer',
  gone: 'the file no longer exists',
  transcriptGone: 'the transcript document no longer exists',
  exportTooLarge: 'the file is too large for Google to export',
  sheetTooLarge: 'the spreadsheet is too large',
  fileTooLarge: 'the file is larger than 25 MB',
  notReadYet: (mimeType: string) => `this file type is not read yet: ${mimeType.slice(0, 100)}`,
  nothingToWatch: 'nothing to watch',
  tooManyChannels: 'too many folder owners and shared drives for instant updates',
  noRenew: 'Google Drive channels cannot be extended; subscribe again',
  outsideSubject: 'a person who is not one the call may act as was refused',
} as const;

export const RATE_LIMIT_DEFAULT_SECONDS = 60;
const RATE_LIMIT_REASONS = new Set(['rateLimitExceeded', 'userRateLimitExceeded']);

export const authExpired = (message: string) => new ConnectorError('auth-expired', message);
export const notSupported = (message: string) => new ConnectorError('not-supported', message);

/** A 404, or a 403 that is not a rate limit: the caller decides what it means (BR3.5, BR4.6). */
export class GoogleRefusal extends ConnectorError {
  readonly status: number;
  readonly reason: string | null;
  constructor(status: number, reason: string | null, endpoint: string) {
    super('not-supported', `Google ${endpoint} answered ${status}`);
    this.status = status;
    this.reason = reason;
  }
}

export const isRefusal = (error: unknown, status?: number): error is GoogleRefusal =>
  error instanceof GoogleRefusal && (status === undefined || error.status === status);

function retryAfter(res: Response) {
  const seconds = Number(res.headers.get('retry-after'));
  return Number.isFinite(seconds) && seconds > 0 ? seconds : RATE_LIMIT_DEFAULT_SECONDS;
}

/** The `reason` of a Google JSON error, or the OAuth `error` and its description. */
export async function readReason(res: Response) {
  try {
    const body = (await res.json()) as {
      error?: string | { errors?: { reason?: unknown }[]; status?: unknown };
      error_description?: unknown;
    };
    if (typeof body.error === 'string')
      return {
        reason: body.error,
        description: typeof body.error_description === 'string' ? body.error_description : '',
      };
    const reason = body.error?.errors?.[0]?.reason;
    return { reason: typeof reason === 'string' ? reason : null, description: '' };
  } catch {
    return { reason: null, description: '' };
  }
}

/** BR6.1 for any answer that is not OK, from any Google endpoint but the token endpoint. */
export async function responseError(res: Response, endpoint: string): Promise<ConnectorError> {
  const { reason } = await readReason(res);
  if (res.status === 401) return authExpired(MESSAGES.keyRefused);
  if (res.status === 429 || (res.status === 403 && reason && RATE_LIMIT_REASONS.has(reason)))
    return new ConnectorError(
      'rate-limited',
      `Google ${endpoint} asked to slow down`,
      retryAfter(res),
    );
  if (res.status >= 500)
    return new ConnectorError('unavailable', `Google ${endpoint} answered ${res.status}`);
  return new GoogleRefusal(res.status, reason, endpoint);
}

/** BR1.3 for the token endpoint: say what to fix. */
export async function tokenError(res: Response): Promise<ConnectorError> {
  if (res.status === 429 || res.status >= 500) return responseError(res, 'oauth.token');
  const { reason, description } = await readReason(res);
  if (reason === 'unauthorized_client' || reason === 'access_denied')
    return authExpired(MESSAGES.delegation);
  // Google names the subject in its description ("Invalid email or User ID"); else the key.
  if (reason === 'invalid_grant' && /email|user/i.test(description))
    return authExpired(MESSAGES.unknownSubject);
  return authExpired(MESSAGES.keyRefused);
}

/** A thrown fetch: the call's signal firing is `timeout`, anything else `unavailable`. */
export function thrownError(error: unknown, signal: AbortSignal, endpoint: string) {
  if (error instanceof ConnectorError) return error;
  if (signal.aborted || (error as { name?: string })?.name === 'AbortError')
    return new ConnectorError('timeout', MESSAGES.timeout);
  return new ConnectorError('unavailable', `Google ${endpoint} could not be reached`);
}
