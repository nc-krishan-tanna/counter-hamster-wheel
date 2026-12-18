/**
 * Key checks at connect time (BR5.1, SD6): Slack `auth.test`, and a Microsoft token request for
 * Teams. Calls go only to the two configured addresses (SD4 allow-list: `SLACK_API_URL` and
 * Microsoft's login address), with a short timeout; a refusal names the field, never the key.
 */
import { ProblemError } from '../domain/errors.ts';
import type { SlackCredentials, TeamsCredentials } from './repo.ts';

export interface PlatformChecker {
  /** The workspace id and name Slack reports for the token. */
  checkSlack(c: SlackCredentials): Promise<{ workspaceId: string; name: string }>;
  checkTeams(c: TeamsCredentials & { tenantId: string }): Promise<void>;
}

const TIMEOUT_MS = 10_000;

export const refused = (field: string, message: string) =>
  new ProblemError('validation-failed', [{ field, message }]);

/** A platform that cannot be reached is not the Admin's mistake: 503, nothing stored. */
const unreachable = () => new ProblemError('dependency-unavailable');

async function call(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw unreachable();
  }
}

export function createPlatformChecker(o: {
  slackApiUrl: string;
  microsoftLoginUrl: string;
}): PlatformChecker {
  return {
    async checkSlack(c) {
      const res = await call(`${o.slackApiUrl}/auth.test`, {
        method: 'POST',
        headers: { authorization: `Bearer ${c.botToken}` },
      });
      if (!res.ok && res.status >= 500) throw unreachable();
      const body = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        team_id?: string;
        team?: string;
      };
      if (!body.ok || !body.team_id)
        throw refused('credentials.botToken', 'Slack refused this bot token.');
      return { workspaceId: body.team_id, name: body.team ?? 'Slack' };
    },

    async checkTeams(c) {
      const res = await call(
        `${o.microsoftLoginUrl}/${encodeURIComponent(c.tenantId)}/oauth2/v2.0/token`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'client_credentials',
            client_id: c.appId,
            client_secret: c.appPassword,
            scope: 'https://api.botframework.com/.default',
          }).toString(),
        },
      );
      if (res.ok) return;
      if (res.status >= 500) throw unreachable();
      const body = (await res.json().catch(() => ({}))) as { error_description?: string };
      const why = body.error_description ?? '';
      // AADSTS90002 / 900023: no such tenant; 700016: no such app; anything else: the password.
      if (/AADSTS90002|AADSTS900023/.test(why))
        throw refused('credentials.tenantId', 'Microsoft does not know this tenant id.');
      if (/AADSTS700016/.test(why))
        throw refused('credentials.appId', 'Microsoft does not know this app id.');
      throw refused('credentials.appPassword', 'Microsoft refused this app password.');
    },
  };
}
