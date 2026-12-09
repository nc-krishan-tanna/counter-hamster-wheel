/**
 * Microsoft refusals to C4 codes (BR6.1) and every message U11 throws (BR1.3, NFR6.6): fixed
 * strings, or templates that take only codes, permission names, scope ids and Graph ids. A Graph
 * error body is read only for `error.code` and then dropped.
 */
import { ConnectorError } from '../contract.ts';

export const MESSAGES = {
  badTenant: 'the tenant id is not a GUID',
  badClient: 'the client id is not a GUID',
  badSecret: 'the client secret must be 1 to 500 characters',
  unknownTenant: 'Microsoft does not know this tenant id',
  unknownApp: 'this client id is not an app in the tenant',
  secretRefused: 'the client secret was refused or has expired',
  consentMissing: (permissions: readonly string[]) =>
    `admin consent is missing for: ${permissions.join(', ')}`,
  uncheckableToken: 'Microsoft returned a token U11 cannot check; try again or contact support',
  otherTenant: 'Microsoft issued the token for another tenant',
  accessPolicy: 'the Teams application access policy does not allow this app to read meetings',
  transcriptsDisabled: 'the tenant does not allow apps to read meeting transcripts',
  timeout: 'the call to Microsoft ran past its time limit',
  unreachable: (scopeId: string) => `a chosen scope is no longer reachable: ${scopeId}`,
  tooManyFeeds: 'the chosen folders span more than 20 libraries and OneDrives; choose fewer',
  tooManyConversations: 'more than 200 channels and chats are chosen; choose fewer',
  positionsTooLong: "the chosen libraries' change positions do not fit; choose fewer libraries",
  linkElsewhere: 'a Graph page link pointed elsewhere',
  gone: 'the file no longer exists',
  fileTooLarge: 'the file is larger than 25 MB',
  notReadYet: (type: string) => `this file type is not read yet: ${type.slice(0, 100)}`,
  conversationGone: 'the conversation no longer exists',
  chatDayEmpty: 'the chat day has no messages',
  transcriptGone: 'the transcript no longer exists',
  tooLong: 'the document is longer than 5,000,000 characters',
  unknownDocument: 'the document id is not one this connector made',
  nothingToWatch: 'nothing to watch',
  tooManyForPush: 'too many libraries and OneDrives for instant updates',
  subscriptionGone: 'Graph no longer knows the subscription; subscribe again',
  badSubscription: 'the subscription id cannot be read; subscribe again',
} as const;

export const RATE_LIMIT_DEFAULT_SECONDS = 60;

export const authExpired = (message: string) => new ConnectorError('auth-expired', message);
export const notSupported = (message: string) => new ConnectorError('not-supported', message);

/**
 * A 404, a 410, or a 403 with every permission present: the caller decides what it means
 * (BR3.5, BR4.8). Carries Graph's error code only.
 */
export class GraphRefusal extends ConnectorError {
  readonly status: number;
  readonly graphCode: string | null;
  constructor(status: number, graphCode: string | null, endpoint: string) {
    super('not-supported', `Microsoft ${endpoint} answered ${status}`);
    this.status = status;
    this.graphCode = graphCode;
  }
}

export const isRefusal = (error: unknown, status?: number): error is GraphRefusal =>
  error instanceof GraphRefusal && (status === undefined || error.status === status);

function retryAfter(res: Response) {
  const seconds = Number(res.headers.get('retry-after'));
  return Number.isFinite(seconds) && seconds > 0 ? seconds : RATE_LIMIT_DEFAULT_SECONDS;
}

/** Graph's `error.code`, or null; the rest of the body is dropped (NFR6.6). */
export async function graphCode(res: Response): Promise<string | null> {
  try {
    const body = (await res.json()) as { error?: { code?: unknown } };
    return typeof body.error?.code === 'string' ? body.error.code.slice(0, 100) : null;
  } catch {
    return null;
  }
}

/** BR6.1 for any Graph answer that is not OK; a 403 reaches the caller as a GraphRefusal. */
export async function responseError(res: Response, endpoint: string): Promise<ConnectorError> {
  const code = await graphCode(res);
  if (res.status === 401) return authExpired(MESSAGES.secretRefused);
  if (res.status === 429 || (res.status === 503 && res.headers.has('retry-after')))
    return new ConnectorError(
      'rate-limited',
      `Microsoft ${endpoint} asked to slow down`,
      retryAfter(res),
    );
  if (res.status >= 500)
    return new ConnectorError('unavailable', `Microsoft ${endpoint} answered ${res.status}`);
  return new GraphRefusal(res.status, code, endpoint);
}

/** A thrown fetch: the call's signal firing is `timeout`, anything else `unavailable`. */
export function thrownError(error: unknown, signal: AbortSignal, endpoint: string) {
  if (error instanceof ConnectorError) return error;
  if (signal.aborted || (error as { name?: string })?.name === 'AbortError')
    return new ConnectorError('timeout', MESSAGES.timeout);
  return new ConnectorError('unavailable', `Microsoft ${endpoint} could not be reached`);
}

/** BR1.3: the AADSTS numbers MSAL reports in `errorNo`, and what the Admin should fix. */
const TOKEN_REFUSALS: Record<string, string> = {
  '90002': MESSAGES.unknownTenant,
  '900023': MESSAGES.unknownTenant,
  '700016': MESSAGES.unknownApp,
  '7000215': MESSAGES.secretRefused,
  '7000222': MESSAGES.secretRefused,
};

/** A failed token request (an MSAL error) to C4 (BR1.3, BR6.1). */
export function tokenError(error: unknown, signal: AbortSignal): ConnectorError {
  if (error instanceof ConnectorError) return error;
  const e = (error ?? {}) as { errorNo?: unknown; status?: unknown; errorCode?: unknown };
  const status = typeof e.status === 'number' ? e.status : 0;
  if (status === 429)
    return new ConnectorError(
      'rate-limited',
      'Microsoft login asked to slow down',
      RATE_LIMIT_DEFAULT_SECONDS,
    );
  if (status >= 500) return new ConnectorError('unavailable', `Microsoft login answered ${status}`);
  if (e.errorNo !== undefined && e.errorNo !== null) {
    const known = TOKEN_REFUSALS[String(e.errorNo)];
    return authExpired(known ?? MESSAGES.secretRefused);
  }
  if (status >= 400) return authExpired(MESSAGES.secretRefused);
  return thrownError(error, signal, 'login');
}
