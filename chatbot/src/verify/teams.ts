/**
 * Teams' token check (SD1 step 3, BR5.5): the link is the one whose tenant equals the activity's
 * `channelData.tenant.id`; the Bot Framework SDK validates the token for that link's app id and
 * tenant; the activity's `serviceUrl` must be https and equal the token's `serviceurl` claim.
 */
import {
  ConfigurationServiceClientCredentialFactory,
  createBotFrameworkAuthenticationFromConfiguration,
} from 'botbuilder';
import type { Activity } from 'botframework-schema';
import type { Link } from '../types.ts';

export interface TeamsActivity {
  id?: string;
  type?: string;
  serviceUrl?: string;
  channelData?: { tenant?: { id?: string } };
  [key: string]: unknown;
}

/** Rejects when the token is not valid for this link; resolves with the token's service address. */
export type TeamsValidator = (
  link: Link,
  authHeader: string,
  activity: TeamsActivity,
) => Promise<{ serviceUrl?: string }>;

/** The production validator: one SDK authentication object per link, kept with the keys. */
export function sdkValidator(): TeamsValidator {
  const byLink = new Map<
    string,
    ReturnType<typeof createBotFrameworkAuthenticationFromConfiguration>
  >();
  return async (link, authHeader, activity) => {
    const id = `${link.chatWorkspaceId}:${link.credentials.appId}`;
    let auth = byLink.get(id);
    if (!auth) {
      auth = createBotFrameworkAuthenticationFromConfiguration(
        null,
        new ConfigurationServiceClientCredentialFactory({
          MicrosoftAppId: link.credentials.appId,
          MicrosoftAppPassword: link.credentials.appPassword,
          MicrosoftAppType: 'SingleTenant',
          MicrosoftAppTenantId: link.externalWorkspaceId,
        }),
      );
      // Keys change rarely and a replaced password makes a new id; keep the map small.
      if (byLink.size > 1_000) byLink.clear();
      byLink.set(id, auth);
    }
    const result = await auth.authenticateRequest(activity as unknown as Activity, authHeader);
    return { serviceUrl: result.claimsIdentity.getClaimValue('serviceurl') ?? undefined };
  };
}

export type TeamsVerdict =
  | { ok: true; link: Link; serviceUrl: string }
  | { ok: false; reason: 'workspace' | 'token' | 'service-url' };

export async function verifyTeams(input: {
  links: Link[];
  authHeader: string;
  activity: TeamsActivity;
  validate: TeamsValidator;
  allowTestHosts: boolean;
}): Promise<TeamsVerdict> {
  const tenant = input.activity.channelData?.tenant?.id;
  const link = input.links.find((l) => l.externalWorkspaceId === tenant);
  if (!link) return { ok: false, reason: 'workspace' };
  // Fail closed: a link missing its app id or password cannot validate a token.
  if (!link.credentials.appId || !link.credentials.appPassword)
    return { ok: false, reason: 'token' };
  if (!/^Bearer\s+\S+$/i.test(input.authHeader)) return { ok: false, reason: 'token' };

  const serviceUrl = input.activity.serviceUrl;
  let url: URL | undefined;
  try {
    url = serviceUrl ? new URL(serviceUrl) : undefined;
  } catch {
    url = undefined;
  }
  if (!serviceUrl || !url || (url.protocol !== 'https:' && !input.allowTestHosts))
    return { ok: false, reason: 'service-url' };

  let claimed: { serviceUrl?: string };
  try {
    claimed = await input.validate(link, input.authHeader, input.activity);
  } catch {
    return { ok: false, reason: 'token' };
  }
  if (claimed.serviceUrl !== serviceUrl) return { ok: false, reason: 'service-url' };
  return { ok: true, link, serviceUrl };
}
