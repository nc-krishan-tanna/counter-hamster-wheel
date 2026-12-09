/**
 * The chat pass (W5; BR3.6, BR3.4, AC1.2.2). Each chosen channel is read for root messages whose
 * conversation changed at or after chatSince minus 10 minutes, paging the newest-first list until
 * older (replies come with each root); each chosen group chat for messages changed in the same
 * window, by lastModifiedDateTime. A channel or chat not chosen is never requested, and a chat
 * that is not a group chat is refused. `chatPosition` keeps the conversation across calls and
 * `chatPage` the place inside it, so a call never returns more than pageSize changes (BR3.4).
 */
import type { z } from 'zod';
import type { ScopeSelection } from '../contract.ts';
import {
  graphGet,
  graphUrl,
  linkPosition,
  MESSAGE_LIMIT_BYTES,
  path,
  withPosition,
} from './client.ts';
import type { Budget, MicrosoftCursor } from './cursor.ts';
import { reachable } from './drives.ts';
import { MESSAGES, notSupported } from './errors.ts';
import { chatSchema, messagePageSchema, rootPageSchema, type GraphMessage } from './schemas.ts';
import type { Session } from './token.ts';

const OVERLAP_MS = 10 * 60_000;
const GRAPH_MESSAGE_PAGE = 50;

export const threadExternalId = (teamId: string, channelId: string, rootId: string) =>
  `thread:${teamId}:${channelId}:${rootId}`;
export const chatDayExternalId = (chatId: string, day: string) => `chatday:${chatId}:${day}`;

/** The latest moment anything in a message changed. */
export const changedAt = (m: GraphMessage) =>
  Math.max(
    Date.parse(m.createdDateTime),
    Date.parse(m.lastModifiedDateTime ?? m.createdDateTime) || 0,
    Date.parse(m.deletedDateTime ?? '') || 0,
  );

/** The chosen chat, refused unless it is a group chat (BR2.2, NFR6.7). */
export async function groupChat(s: Session, scopeId: string, chatId: string) {
  const chat = await reachable(scopeId, () =>
    graphGet(s, graphUrl(path`/chats/${chatId}`, { $expand: 'members' }), 'chat.get', chatSchema),
  );
  if (chat.chatType !== 'group') throw notSupported(MESSAGES.unreachable(scopeId));
  return chat;
}

/**
 * Reads one conversation's newest-first list from the place kept in `cursor.chatPage`, handing
 * each item to `each` (which answers `true` once the list is older than the window). On a full
 * page or at 45 seconds it keeps Graph's page and how many of its items are done, so the next
 * call carries on there (BR3.4). True when the conversation is done.
 */
async function readConversation<T>(
  s: Session,
  url: URL,
  endpoint: string,
  schema: z.ZodType<{ value: T[]; '@odata.nextLink'?: string | undefined }>,
  cursor: MicrosoftCursor,
  budget: Budget,
  each: (item: T) => boolean,
): Promise<boolean> {
  let position = cursor.chatPage?.position;
  let offset = cursor.chatPage?.offset ?? 0;
  for (;;) {
    const page = await graphGet(
      s,
      withPosition(new URL(url), position),
      endpoint,
      schema,
      MESSAGE_LIMIT_BYTES,
    );
    budget.read();
    for (const [i, item] of page.value.entries()) {
      if (i < offset) continue;
      if (budget.full()) {
        cursor.chatPage = { ...(position ? { position } : {}), offset: i };
        return false;
      }
      if (each(item)) return true;
    }
    const link = page['@odata.nextLink'];
    if (!link) return true;
    position = linkPosition(link);
    offset = 0;
    if (budget.late() || budget.full()) {
      cursor.chatPage = { position, offset };
      return false;
    }
  }
}

/** One channel's conversations changed since `since`, newest first, until older. */
function channelChanges(
  s: Session,
  scopeId: string,
  teamId: string,
  channelId: string,
  since: number,
  cursor: MicrosoftCursor,
  budget: Budget,
): Promise<boolean> {
  const url = graphUrl(path`/teams/${teamId}/channels/${channelId}/messages`, {
    $top: GRAPH_MESSAGE_PAGE,
    $expand: 'replies',
  });
  return reachable(scopeId, () =>
    readConversation(s, url, 'channel.messages', rootPageSchema, cursor, budget, (root) => {
      const chain = Math.max(changedAt(root), ...(root.replies ?? []).map(changedAt));
      // The list is newest conversation first: an older one ends this channel.
      if (chain < since) return true;
      const externalId = threadExternalId(teamId, channelId, root.id);
      if (root.deletedDateTime) budget.report({ type: 'delete', externalId });
      else if ((root.messageType ?? 'message') === 'message')
        budget.report({ type: 'upsert', externalId, scopeId });
      return false;
    }),
  );
}

/** One group chat's days touched since `since` (BR3.6). */
async function chatChanges(
  s: Session,
  scopeId: string,
  chatId: string,
  since: number,
  cursor: MicrosoftCursor,
  budget: Budget,
): Promise<boolean> {
  await groupChat(s, scopeId, chatId);
  const url = graphUrl(path`/chats/${chatId}/messages`, {
    $top: GRAPH_MESSAGE_PAGE,
    $filter: `lastModifiedDateTime gt ${new Date(since).toISOString()}`,
    $orderby: 'lastModifiedDateTime desc',
  });
  return reachable(scopeId, () =>
    readConversation(s, url, 'chat.messages', messagePageSchema, cursor, budget, (m) => {
      budget.report({
        type: 'upsert',
        externalId: chatDayExternalId(chatId, m.createdDateTime.slice(0, 10)),
        scopeId,
      });
      return false;
    }),
  );
}

/** Runs (or resumes) the chat pass; true when every chosen conversation is done. */
export async function chatPass(
  s: Session,
  scopes: readonly ScopeSelection[],
  cursor: MicrosoftCursor,
  budget: Budget,
): Promise<boolean> {
  const conversations = scopes.filter((x) => x.kind === 'channel').map((x) => x.scopeId);
  const since = Date.parse(cursor.chatSince ?? new Date(budget.started).toISOString()) - OVERLAP_MS;
  for (const [i, scopeId] of conversations.entries()) {
    if (i < (cursor.chatPosition ?? 0)) continue;
    if (budget.full() || budget.late()) {
      cursor.chatPosition = i;
      return false;
    }
    // Channel and chat ids contain colons ('19:...@thread.tacv2'); team ids are GUIDs.
    const [, teamId, channelId] = /^channel:([^:]+):(.+)$/.exec(scopeId) ?? [];
    const [, chatId] = /^chat:(.+)$/.exec(scopeId) ?? [];
    let finished: boolean;
    if (teamId && channelId)
      finished = await channelChanges(s, scopeId, teamId, channelId, since, cursor, budget);
    else if (chatId) finished = await chatChanges(s, scopeId, chatId, since, cursor, budget);
    else throw notSupported(MESSAGES.unreachable(scopeId));
    if (!finished) {
      cursor.chatPosition = i;
      return false;
    }
    // The kept place belonged to this conversation only.
    delete cursor.chatPage;
  }
  delete cursor.chatPosition;
  cursor.chatSince = new Date(budget.started).toISOString();
  return true;
}
