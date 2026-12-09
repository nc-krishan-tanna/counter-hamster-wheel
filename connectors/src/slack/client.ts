/**
 * The Slack Web API client (NFR5.29, BR6.2): the only code that calls `ctx.fetch`. Every request
 * is `POST https://slack.com/api/<method>` for one of seven fixed methods, with the bot token in
 * the Authorization header and every value form-encoded (so ids, cursors and ts values are never
 * part of the URL). Each answer is read with a byte limit and checked against its schema;
 * failures become C4 codes (BR6.1).
 */
import type { z } from 'zod';
import { ConnectorError, type CallContext } from '../contract.ts';
import { MESSAGES, slackError, statusError, thrownError } from './errors.ts';

export const SLACK_ORIGIN = 'https://slack.com';

/** NFR12.18, R-04: every Slack method U12 may call; `conversations.join` is the one that changes anything. */
export const METHODS = [
  'auth.test',
  'conversations.list',
  'conversations.history',
  'conversations.replies',
  'conversations.join',
  'users.info',
  'chat.getPermalink',
] as const;
export type SlackMethod = (typeof METHODS)[number];

export const JSON_LIMIT_BYTES = 1024 * 1024;
export const BIG_LIMIT_BYTES = 4 * 1024 * 1024;
const BIG: readonly SlackMethod[] = ['conversations.history', 'conversations.replies'];

/** One operation's call context and bot token; never kept past the call (NFR14.6). */
export interface Session {
  ctx: CallContext;
  token: string;
}

export type Form = Record<string, string | number | boolean | undefined>;

/** Reads an answer's bytes, stopping as soon as it passes `limit`. */
async function readLimited(res: Response, limit: number, method: string, signal: AbortSignal) {
  if (!res.body) return new Uint8Array();
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => undefined);
        throw new ConnectorError('unavailable', MESSAGES.tooLarge(method));
      }
      chunks.push(value);
    }
  } catch (error) {
    throw thrownError(error, signal, method);
  }
  return Buffer.concat(chunks);
}

/** One Slack call: the parsed answer and the response headers (for `x-oauth-scopes`). */
export async function slackCall<S extends z.ZodType>(
  s: Session,
  method: SlackMethod,
  form: Form,
  schema: S,
): Promise<{ body: z.infer<S>; headers: Headers }> {
  if (!(METHODS as readonly string[]).includes(method))
    throw new ConnectorError('unavailable', MESSAGES.notAllowed(String(method)));
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(form))
    if (value !== undefined) params.set(name, String(value));

  let res: Response;
  try {
    res = await s.ctx.fetch(new URL(`/api/${method}`, SLACK_ORIGIN).toString(), {
      method: 'POST',
      headers: {
        authorization: `Bearer ${s.token}`,
        'content-type': 'application/x-www-form-urlencoded; charset=utf-8',
      },
      body: params.toString(),
      redirect: 'error',
      signal: s.ctx.signal,
    });
  } catch (error) {
    throw thrownError(error, s.ctx.signal, method);
  }
  if (res.status !== 200) {
    await res.body?.cancel().catch(() => undefined);
    throw statusError(method, res.status, res.headers);
  }
  const bytes = await readLimited(
    res,
    BIG.includes(method) ? BIG_LIMIT_BYTES : JSON_LIMIT_BYTES,
    method,
    s.ctx.signal,
  );
  let answer: { ok?: unknown; error?: unknown; needed?: unknown };
  try {
    answer = JSON.parse(Buffer.from(bytes).toString('utf8')) as typeof answer;
  } catch {
    throw new ConnectorError('unavailable', MESSAGES.unexpected(method));
  }
  if (!answer || typeof answer !== 'object')
    throw new ConnectorError('unavailable', MESSAGES.unexpected(method));
  if (answer.ok !== true) throw slackError(method, answer, res.headers);
  const checked = schema.safeParse(answer);
  if (!checked.success) throw new ConnectorError('unavailable', MESSAGES.unexpected(method));
  return { body: checked.data, headers: res.headers };
}
