/** Teams posting (Bot Connector REST). Only `reply/index.ts` imports this. */
import type { Card } from '../content.ts';
import type { Outbound } from '../http.ts';
import type { Link } from '../types.ts';

export type TeamsTarget =
  | { kind: 'teams-dm'; serviceUrl: string; conversationId: string }
  | {
      kind: 'teams-dm-with-note';
      serviceUrl: string;
      channelConversationId: string;
      userId: string;
      tenantId: string;
    };

export type PostResult = { ok: true } | { ok: false; keyProblem: boolean };

export function adaptiveCard(card: Card) {
  return {
    type: 'message',
    attachments: [
      {
        contentType: 'application/vnd.microsoft.card.adaptive',
        content: {
          $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
          type: 'AdaptiveCard',
          version: '1.4',
          body: [
            ...(card.title
              ? [{ type: 'TextBlock', text: card.title, weight: 'Bolder', wrap: true }]
              : []),
            ...card.lines.map((text) => ({ type: 'TextBlock', text, wrap: true })),
          ],
          actions: [
            ...(card.link
              ? [{ type: 'Action.OpenUrl', title: card.link.label, url: card.link.url }]
              : []),
            ...(card.buttons ?? []).map((b) => ({
              type: 'Action.Submit',
              title: b.label,
              data: JSON.parse(b.value) as unknown,
            })),
          ],
        },
      },
    ],
  };
}

const base = (serviceUrl: string) => serviceUrl.replace(/\/+$/, '');

export function createTeamsClient(d: { outbound: Outbound; loginUrl: string; link: Link }) {
  let token: { value: string; until: number } | undefined;

  /** Client-credentials token for the Bot Connector, kept until a minute before it expires. */
  async function accessToken(): Promise<string | { keyProblem: boolean }> {
    if (token && token.until > Date.now()) return token.value;
    try {
      const res = await d.outbound.fetch(
        `${d.loginUrl}/${d.link.externalWorkspaceId}/oauth2/v2.0/token`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'client_credentials',
            client_id: d.link.credentials.appId ?? '',
            client_secret: d.link.credentials.appPassword ?? '',
            scope: 'https://api.botframework.com/.default',
          }).toString(),
        },
      );
      if (!res.ok) return { keyProblem: res.status === 400 || res.status === 401 };
      const body = (await res.json()) as { access_token?: string; expires_in?: number };
      if (!body.access_token) return { keyProblem: false };
      token = {
        value: body.access_token,
        until: Date.now() + ((body.expires_in ?? 300) - 60) * 1000,
      };
      return token.value;
    } catch {
      return { keyProblem: false };
    }
  }

  async function call(
    serviceUrl: string,
    path: string,
    method: 'GET' | 'POST',
    body?: unknown,
  ): Promise<{ ok: true; body: Record<string, unknown> } | { ok: false; keyProblem: boolean }> {
    const t = await accessToken();
    if (typeof t !== 'string') return { ok: false, keyProblem: t.keyProblem };
    try {
      const res = await d.outbound.fetch(
        `${base(serviceUrl)}${path}`,
        {
          method,
          headers: { authorization: `Bearer ${t}`, 'content-type': 'application/json' },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        },
        'teams-service',
      );
      if (!res.ok) return { ok: false, keyProblem: false };
      return {
        ok: true,
        body: ((await res.json().catch(() => ({}))) as Record<string, unknown>) ?? {},
      };
    } catch {
      return { ok: false, keyProblem: false };
    }
  }

  const activities = (serviceUrl: string, conversationId: string, activity: unknown) =>
    call(serviceUrl, `/v3/conversations/${encodeURI(conversationId)}/activities`, 'POST', activity);

  return {
    /** Posts into an existing conversation. */
    post: (serviceUrl: string, conversationId: string, card: Card): Promise<PostResult> =>
      activities(serviceUrl, conversationId, adaptiveCard(card)).then((r) =>
        r.ok ? { ok: true } : r,
      ),
    note: (serviceUrl: string, conversationId: string, text: string) =>
      activities(serviceUrl, conversationId, { type: 'message', text }),
    /** A one-to-one conversation with the person (BR1.5); returns its id. */
    async openDirect(serviceUrl: string, userId: string, tenantId: string) {
      const r = await call(serviceUrl, '/v3/conversations', 'POST', {
        bot: { id: d.link.credentials.appId },
        members: [{ id: userId }],
        isGroup: false,
        tenantId,
        channelData: { tenant: { id: tenantId } },
      });
      return r.ok && typeof r.body.id === 'string' ? r.body.id : null;
    },
    async email(
      serviceUrl: string,
      conversationId: string,
      userId: string,
    ): Promise<string | null> {
      const r = await call(
        serviceUrl,
        `/v3/conversations/${encodeURI(conversationId)}/members/${encodeURIComponent(userId)}`,
        'GET',
      );
      const e = r.ok ? (r.body.email ?? r.body.userPrincipalName) : null;
      return typeof e === 'string' ? e : null;
    },
  };
}
