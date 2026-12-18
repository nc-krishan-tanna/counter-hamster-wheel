/**
 * The only place a message is posted (SD3, BR1.5): every reply goes through a `ReplyTarget`, so
 * there is no way to post a private answer into a shared channel. Slack channel questions get
 * ephemeral replies; Teams channel questions get a one-to-one conversation plus a neutral note.
 */
import { CHANNEL_NOTE, type Card } from '../content.ts';
import type { Outbound } from '../http.ts';
import type { DmReference, Link } from '../types.ts';
import { postSlack, slackEmail, type SlackTarget } from './slack.ts';
import { createTeamsClient, type TeamsTarget } from './teams.ts';

export type ReplyTarget = SlackTarget | TeamsTarget;

export interface ReplySession {
  /** False when the platform refused (a bad key is also reported through `onKeyResult`). */
  send(card: Card): Promise<boolean>;
  /** A direct-message reference learnt while replying (a new Teams one-to-one conversation). */
  readonly dmReference?: DmReference;
}

export function createReplier(d: {
  outbound: Outbound;
  slackApiUrl: string;
  teamsLoginUrl: string;
  /** BR5.6: called after each platform call that proves the keys good or bad. */
  onKeyResult(linkId: string, ok: boolean): void;
}) {
  const teamsClients = new Map<string, ReturnType<typeof createTeamsClient>>();
  const teams = (link: Link) => {
    const id = `${link.chatWorkspaceId}:${link.credentials.appId}:${link.credentials.appPassword?.length}`;
    let client = teamsClients.get(id);
    if (!client) {
      if (teamsClients.size > 1_000) teamsClients.clear();
      client = createTeamsClient({ outbound: d.outbound, loginUrl: d.teamsLoginUrl, link });
      teamsClients.set(id, client);
    }
    return client;
  };
  const report = (link: Link, r: { ok: boolean; keyProblem?: boolean }) => {
    if (r.ok) d.onKeyResult(link.chatWorkspaceId, true);
    else if (r.keyProblem) d.onKeyResult(link.chatWorkspaceId, false);
    return r.ok;
  };

  return {
    session(link: Link, target: ReplyTarget): ReplySession {
      const slackDeps = {
        outbound: d.outbound,
        apiUrl: d.slackApiUrl,
        botToken: link.credentials.botToken ?? '',
      };
      if (
        target.kind === 'slack-dm' ||
        target.kind === 'slack-ephemeral' ||
        target.kind === 'slack-response'
      )
        return { send: async (card) => report(link, await postSlack(slackDeps, target, card)) };

      const client = teams(link);
      if (target.kind === 'teams-dm')
        return {
          send: async (card) =>
            report(link, await client.post(target.serviceUrl, target.conversationId, card)),
        };

      let direct: string | null = null;
      const session: ReplySession & { dmReference?: DmReference } = {
        async send(card) {
          if (!direct) {
            direct = await client.openDirect(target.serviceUrl, target.userId, target.tenantId);
            if (!direct) return false;
            session.dmReference = { serviceUrl: target.serviceUrl, conversationId: direct };
            const first = report(link, await client.post(target.serviceUrl, direct, card));
            if (first)
              await client.note(target.serviceUrl, target.channelConversationId, CHANNEL_NOTE);
            return first;
          }
          return report(link, await client.post(target.serviceUrl, direct, card));
        },
      };
      return session;
    },

    /** The person's work email from the platform, or null (BR4.4). */
    async email(
      link: Link,
      userId: string,
      teamsConversation?: { serviceUrl: string; conversationId: string },
    ) {
      if (link.credentials.botToken !== undefined)
        return slackEmail(
          { outbound: d.outbound, apiUrl: d.slackApiUrl, botToken: link.credentials.botToken },
          userId,
        );
      if (!teamsConversation) return null;
      return teams(link).email(
        teamsConversation.serviceUrl,
        teamsConversation.conversationId,
        userId,
      );
    },
  };
}

export type Replier = ReturnType<typeof createReplier>;
