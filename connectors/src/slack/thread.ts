/**
 * fetchDocument (W5; BR4.1 to BR4.4): one thread, its first message and every reply, oldest
 * first, as `<author> (<time>):` blocks of plain text. Files are named, never read (NFR6.10).
 * The title names the channel by its id: the seven allowed methods (NFR12.18) have no cheap way
 * to read one channel's name.
 */
import { MAX_TEXT_CHARS, type FetchedDocument } from '../contract.ts';
import { slackCall, type Session } from './client.ts';
import { isRefusal, MESSAGES, notSupported } from './errors.ts';
import { inChannel } from './history.ts';
import { mentionedUsers, toPlainText } from './markup.ts';
import {
  counts,
  parseThreadId,
  permalinkSchema,
  repliesPageSchema,
  userInfoSchema,
  type SlackMessage,
} from './schemas.ts';

const DELETED = 'This message was deleted.';
const TITLE_CHARS = 80;
const iso = (ts: string) => new Date(Number(ts) * 1000).toISOString();
const gone = () => notSupported(MESSAGES.conversationGone);

/** Names looked up once per person per call (NFR12.20); an unknown person keeps their id. */
function people(s: Session) {
  const names = new Map<string, string>();
  return {
    async load(ids: readonly string[]) {
      for (const id of ids) {
        if (names.has(id)) continue;
        try {
          const { body } = await slackCall(s, 'users.info', { user: id }, userInfoSchema);
          const u = body.user;
          names.set(
            id,
            u.profile?.display_name || u.profile?.real_name || u.real_name || u.name || id,
          );
        } catch (error) {
          if (!isRefusal(error, 'user_not_found', 'user_not_visible')) throw error;
          names.set(id, id);
        }
      }
    },
    name: (id: string) => names.get(id) ?? id,
  };
}

/** Every reply page, oldest first; a vanished thread or channel is gone (BR4.4). */
async function readThread(s: Session, channel: string, ts: string): Promise<SlackMessage[]> {
  const messages: SlackMessage[] = [];
  let cursor: string | undefined;
  do {
    const { body } = await inChannel(s, channel, async () => {
      try {
        return await slackCall(
          s,
          'conversations.replies',
          { channel, ts, limit: 999, cursor },
          repliesPageSchema,
        );
      } catch (error) {
        if (isRefusal(error, 'thread_not_found', 'channel_not_found')) throw gone();
        throw error;
      }
    });
    messages.push(...body.messages);
    cursor = body.response_metadata?.next_cursor || undefined;
  } while (cursor);
  return messages;
}

export async function fetchDocument(s: Session, externalId: string): Promise<FetchedDocument> {
  const id = parseThreadId(externalId);
  if (!id) throw notSupported(MESSAGES.unknownDocument);
  const kept = (await readThread(s, id.channel, id.ts)).filter(
    (m) => counts(m) && !(m.subtype === 'tombstone' || m.text === DELETED),
  );
  if (kept.length === 0) throw gone();

  const who = people(s);
  await who.load([
    ...new Set(kept.flatMap((m) => [...(m.user ? [m.user] : []), ...mentionedUsers(m.text ?? '')])),
  ]);
  const author = (m: SlackMessage) =>
    m.user ? who.name(m.user) : m.bot_profile?.name || m.username || 'unknown';
  const plain = (m: SlackMessage) =>
    [
      toPlainText(m.text ?? '', who.name),
      ...(m.files ?? []).map((f) => `[file: ${f.name ?? 'unnamed'}]`),
    ]
      .filter(Boolean)
      .join('\n');

  // BR4.3: cut at a message boundary, never inside one.
  let text = '';
  for (const m of kept) {
    const block = `${author(m)} (${iso(m.ts)}):\n${plain(m)}`;
    const next = text ? `${text}\n\n${block}` : block;
    if (next.length > MAX_TEXT_CHARS) break;
    text = next;
  }
  // With no text, nothing was kept or the first message alone is over the limit.
  const first = kept[0];
  if (!text || !first) throw notSupported(MESSAGES.tooLong);

  const latest = Math.max(...kept.flatMap((m) => [Number(m.ts), Number(m.edited?.ts ?? 0)]));
  const { body } = await slackCall(
    s,
    'chat.getPermalink',
    { channel: id.channel, message_ts: id.ts },
    permalinkSchema,
  );
  return {
    externalId,
    kind: 'message',
    title: `#${id.channel}: ${plain(first).replace(/\s+/g, ' ').trim().slice(0, TITLE_CHARS)}`,
    url: body.permalink,
    author: author(first).slice(0, 200),
    sourceTimestamp: new Date(latest * 1000).toISOString(),
    text,
  };
}
