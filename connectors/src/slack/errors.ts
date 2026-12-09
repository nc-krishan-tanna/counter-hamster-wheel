/**
 * Slack refusals to C4 codes (BR6.1, BR1.3) and every message U12 throws (NFR6.9): fixed strings,
 * or templates that take only Slack error codes, permission names and channel ids. A Slack error
 * answer is read only for `error` and `needed`, then dropped.
 */
import { ConnectorError } from '../contract.ts';

export const MESSAGES = {
  notBotToken: 'this is not a bot token (it starts with xoxb-)',
  badSigningSecret:
    "the signing secret should be 32 letters and digits from the app's Basic Information page",
  revoked: 'Slack refused the bot token: it was revoked, or the app was removed from the workspace',
  permissionsMissing: (permissions: readonly string[]) =>
    `the app is missing: ${permissions.join(', ')}; add them and reinstall it`,
  permissionMissing: (permission: string) => `the app is missing: ${permission}`,
  enterprise: 'install the app in one workspace',
  tooManyChannels: 'choose at most 50 Slack channels',
  notAChannel: 'a chosen scope is not a Slack channel',
  channelGone: (channelId: string) =>
    `the Slack channel ${channelId} no longer exists or was archived`,
  invitePrivate: (channelId: string) => `invite the app to the private channel ${channelId}`,
  joinFailed: (channelId: string, code: string) =>
    `the app could not join the Slack channel ${channelId}: ${code}`,
  conversationGone: 'the conversation no longer exists',
  unknownDocument: 'the document id is not one this connector made',
  tooLong: 'the first message is longer than 5,000,000 characters',
  timeout: 'the call to Slack ran past its time limit',
  pageCursorTooLong: "Slack's paging cursor is longer than 500 characters",
  tooLarge: (method: string) => `Slack ${method} answered with more than its byte limit`,
  unexpected: (method: string) => `Slack ${method} answered in an unexpected shape`,
  unreachable: (method: string) => `Slack ${method} could not be reached`,
  answered: (method: string, code: string) => `Slack ${method} answered ${code}`,
  slowDown: (method: string) => `Slack ${method} asked to slow down`,
  notAllowed: (method: string) => `the Slack method ${method.slice(0, 60)} is not allowed`,
} as const;

export const RATE_LIMIT_DEFAULT_SECONDS = 60;

/** BR1.3: Slack's codes for a token that no longer works (AC1.3.3). */
const AUTH_CODES = new Set([
  'invalid_auth',
  'not_authed',
  'token_revoked',
  'token_expired',
  'account_inactive',
]);
/** BR6.1: Slack's own server-side failures. */
const SERVER_CODES = new Set([
  'fatal_error',
  'internal_error',
  'service_unavailable',
  'request_timeout',
]);
/** BR3.5: a chosen channel that vanished or was archived. */
const GONE_CODES = new Set(['channel_not_found', 'is_archived']);

/** Only Slack's own code shapes are ever repeated in a message (NFR6.9). */
const safeCode = (code: unknown) =>
  typeof code === 'string' && /^[a-z0-9_]{1,60}$/.test(code) ? code : 'an unknown error';
const safePermission = (value: unknown) =>
  typeof value === 'string' && /^[a-z:._,-]{1,200}$/.test(value) ? value : 'a permission';

export const authExpired = (message: string) => new ConnectorError('auth-expired', message);
export const notSupported = (message: string) => new ConnectorError('not-supported', message);

/**
 * Slack answered `ok: false` with a code the caller may decide on (`not_in_channel`,
 * `thread_not_found`, `channel_not_found`...). Carries the code only.
 */
export class SlackRefusal extends ConnectorError {
  readonly slackCode: string;
  constructor(method: string, slackCode: string) {
    super('unavailable', MESSAGES.answered(method, slackCode));
    this.slackCode = slackCode;
  }
}

export const isRefusal = (error: unknown, ...codes: string[]): error is SlackRefusal =>
  error instanceof SlackRefusal && (codes.length === 0 || codes.includes(error.slackCode));

function retryAfter(headers: Headers) {
  const seconds = Number(headers.get('retry-after'));
  return Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : RATE_LIMIT_DEFAULT_SECONDS;
}

/** BR6.1 for an HTTP status that is not 200. */
export function statusError(method: string, status: number, headers: Headers): ConnectorError {
  if (status === 429)
    return new ConnectorError('rate-limited', MESSAGES.slowDown(method), retryAfter(headers));
  return new ConnectorError('unavailable', MESSAGES.answered(method, `HTTP ${status}`));
}

/** BR6.1 and BR1.3 for an `ok: false` answer. */
export function slackError(
  method: string,
  answer: { error?: unknown; needed?: unknown },
  headers: Headers,
): ConnectorError {
  const code = safeCode(answer.error);
  if (AUTH_CODES.has(code)) return authExpired(MESSAGES.revoked);
  if (code === 'missing_scope')
    return authExpired(MESSAGES.permissionMissing(safePermission(answer.needed)));
  if (code === 'ratelimited')
    return new ConnectorError('rate-limited', MESSAGES.slowDown(method), retryAfter(headers));
  if (SERVER_CODES.has(code))
    return new ConnectorError('unavailable', MESSAGES.answered(method, code));
  return new SlackRefusal(method, code);
}

/** BR3.5: a refusal about a chosen channel, named by its id. */
export function channelError(error: unknown, channelId: string): unknown {
  if (isRefusal(error) && GONE_CODES.has(error.slackCode))
    return notSupported(MESSAGES.channelGone(channelId));
  return error;
}

/** A thrown fetch: the call's signal firing is `timeout`, anything else `unavailable`. */
export function thrownError(error: unknown, signal: AbortSignal, method: string) {
  if (error instanceof ConnectorError) return error;
  if (signal.aborted || (error as { name?: string })?.name === 'AbortError')
    return new ConnectorError('timeout', MESSAGES.timeout);
  return new ConnectorError('unavailable', MESSAGES.unreachable(method));
}
