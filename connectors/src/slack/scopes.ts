/**
 * Granted permissions (BR1.2, NFR5.27, R-02) and channel options (BR2.1, NFR4.14, NFR6.10).
 * Slack reports a token's granted scopes in the `x-oauth-scopes` header; `conversations.list`
 * is asked for public and private channels only, so direct messages are never requested.
 */
import type { ScopeOption } from '../contract.ts';
import { slackCall, type Session } from './client.ts';
import { checkPageCursor } from './cursor.ts';
import { authExpired, MESSAGES, notSupported } from './errors.ts';
import { REQUIRED_PERMISSIONS } from './manifest.ts';
import { authTestSchema, channelScopeId, isChannelId, listPageSchema } from './schemas.ts';

export const MAX_OPTIONS = 2_000;
export const DESCRIBE_TIME_LIMIT_MS = 25_000;
const LABEL_MAX = 200;

/** The BR1.4 permissions the header does not list; no header lists none (R-02). */
export function missingPermissions(headers: Headers): string[] {
  const granted = new Set(
    (headers.get('x-oauth-scopes') ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );
  return REQUIRED_PERMISSIONS.filter((p) => !granted.has(p));
}

/** auth.test (no permission of its own): the team id, after the install checks (BR1.2, R-02). */
export async function checkInstall(s: Session): Promise<string> {
  const { body, headers } = await slackCall(s, 'auth.test', {}, authTestSchema);
  if (body.is_enterprise_install) throw notSupported(MESSAGES.enterprise);
  const missing = missingPermissions(headers);
  if (missing.length > 0) throw authExpired(MESSAGES.permissionsMissing(missing));
  return body.team_id;
}

const label = (c: { name: string; is_private?: boolean; is_ext_shared?: boolean }) =>
  `#${c.name}${c.is_private ? ' (private)' : ''}${c.is_ext_shared ? ' (shared with other companies)' : ''}`.slice(
    0,
    LABEL_MAX,
  );

/** BR2.1: at most 2,000 options, sorted by label; stops at 25 seconds with what it has. */
export async function describeScopes(s: Session): Promise<ScopeOption[]> {
  const started = Date.now();
  const options: ScopeOption[] = [];
  let cursor: string | undefined;
  do {
    const { body } = await slackCall(
      s,
      'conversations.list',
      {
        types: 'public_channel,private_channel',
        exclude_archived: true,
        limit: 1000,
        cursor,
      },
      listPageSchema,
    );
    for (const c of body.channels)
      if (isChannelId(c.id) && !c.is_archived && options.length < MAX_OPTIONS)
        options.push({ scopeId: channelScopeId(c.id), kind: 'channel', label: label(c) });
    const next = body.response_metadata?.next_cursor;
    cursor = next ? checkPageCursor(next) : undefined;
  } while (cursor && options.length < MAX_OPTIONS && Date.now() - started < DESCRIBE_TIME_LIMIT_MS);
  return options.sort((a, b) => a.label.localeCompare(b.label));
}
