/**
 * Reading one document (W7; BR4.1 to BR4.8, NFR4.13, NFR10.10). The externalId says what it is:
 * `file:<driveId>:<itemId>`, `thread:<teamId>:<channelId>:<rootId>`, `chatday:<chatId>:<day>` or
 * `meet:<organiserId>:<meetingId>:<transcriptId>`. Office and PDF files are handed over raw for U8
 * to extract; text and Markdown as text; conversations as '<author> (<time>):' blocks, oldest
 * first; transcripts as '<speaker>: <words>' lines. Any refusal concerns this document alone.
 */
import { ConnectorError, MAX_TEXT_CHARS, type FetchedDocument } from '../contract.ts';
import {
  download,
  FILE_LIMIT_BYTES,
  graphGet,
  graphPages,
  graphText,
  graphUrl,
  MESSAGE_LIMIT_BYTES,
  path,
  type GraphRequest,
} from './client.ts';
import { changedAt, groupChat } from './chats.ts';
import { isRefusal, MESSAGES, notSupported } from './errors.ts';
import { messageText } from './html.ts';
import {
  channelSchema,
  channelMessageSchema,
  driveItemSchema,
  meetingSchema,
  messagePageSchema,
  teamSchema,
  transcriptInfoSchema,
  userSchema,
  type GraphMessage,
} from './schemas.ts';
import { chatLabel } from './scopes.ts';
import type { Session } from './token.ts';
import { vttToText } from './vtt.ts';

const MAX_TITLE = 500;
const MAX_URL = 2_000;
const MAX_AUTHOR = 200;
/** BR4.4: a thread without a subject is titled with the start of its first message. */
const TITLE_START = 80;
const GRAPH_MESSAGE_PAGE = 50;

const MIME = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pdf: 'application/pdf',
  text: 'text/plain',
  markdown: 'text/markdown',
} as const;
/** BR4.1: handed over raw; U8 extracts their text. */
const RAW_ONLY = new Set<string>([MIME.docx, MIME.pptx, MIME.xlsx, MIME.pdf]);
/** BR4.2: read as text. */
const TEXT = new Set<string>([MIME.text, MIME.markdown]);
/** NFR12.15: the type by extension when Graph gives none or `application/octet-stream`. */
const BY_EXTENSION: Record<string, string> = {
  docx: MIME.docx,
  pptx: MIME.pptx,
  xlsx: MIME.xlsx,
  pdf: MIME.pdf,
  txt: MIME.text,
  md: MIME.markdown,
  markdown: MIME.markdown,
};

const tooLong = () => notSupported(MESSAGES.tooLong);
const LONG: GraphRequest = { tooLarge: tooLong };

/** The common fields, cut to the contract's lengths (BR4.8). */
function document(
  externalId: string,
  kind: FetchedDocument['kind'],
  title: string,
  url: string | null | undefined,
  author: string | null | undefined,
  sourceTimestamp: string,
): FetchedDocument {
  return {
    externalId,
    kind,
    title: title.slice(0, MAX_TITLE),
    ...(url ? { url: url.slice(0, MAX_URL) } : {}),
    ...(author ? { author: author.slice(0, MAX_AUTHOR) } : {}),
    sourceTimestamp,
  };
}

/** A refusal or 404 for this document becomes its own `not-supported` message. */
async function orGone<T>(message: string, read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (isRefusal(error, 404) || isRefusal(error, 410)) throw notSupported(message);
    throw error;
  }
}

function fileType(name: string, mimeType: string | undefined) {
  if (mimeType && mimeType !== 'application/octet-stream') return mimeType;
  const extension = /\.([^.]+)$/.exec(name)?.[1]?.toLowerCase() ?? '';
  return BY_EXTENSION[extension] ?? mimeType ?? 'unknown';
}

/** BR4.1 to BR4.3. */
async function fetchFile(s: Session, externalId: string, driveId: string, itemId: string) {
  const item = await orGone(MESSAGES.gone, () =>
    graphGet(s, graphUrl(path`/drives/${driveId}/items/${itemId}`), 'item.get', driveItemSchema),
  );
  if (item.deleted) throw notSupported(MESSAGES.gone);
  const name = item.name ?? itemId;
  if (!item.file) throw notSupported(MESSAGES.notReadYet(item.package ? 'package' : 'folder'));
  const type = fileType(name, item.file.mimeType);
  if (!RAW_ONLY.has(type) && !TEXT.has(type)) throw notSupported(MESSAGES.notReadYet(type));
  if ((item.size ?? 0) > FILE_LIMIT_BYTES) throw notSupported(MESSAGES.fileTooLarge);
  const link = item['@microsoft.graph.downloadUrl'];
  if (!link)
    throw new ConnectorError('unavailable', 'Microsoft item.get gave no usable download link');
  const raw = await orGone(MESSAGES.gone, () =>
    download(s, link, FILE_LIMIT_BYTES, 'file.content'),
  );
  const base = document(
    externalId,
    'document',
    name,
    item.webUrl,
    item.lastModifiedBy?.user?.displayName,
    item.lastModifiedDateTime ?? new Date().toISOString(),
  );
  if (RAW_ONLY.has(type)) return { ...base, raw, mediaType: type };
  const text = new TextDecoder().decode(raw);
  if (text.length > MAX_TEXT_CHARS) throw tooLong();
  return { ...base, text, raw, mediaType: type };
}

const authorOf = (m: GraphMessage) =>
  m.from?.user?.displayName ?? m.from?.application?.displayName ?? 'Unknown';

/**
 * The kept messages as '<author> (<time>):' blocks, oldest first; deleted and system messages
 * are left out (BR4.4, BR4.5). Past 5,000,000 characters it stops (NFR4.13).
 */
function conversation(messages: readonly GraphMessage[]) {
  const kept = messages
    .filter((m) => !m.deletedDateTime)
    .map((m) => ({ m, text: messageText(m) }))
    .filter((x): x is { m: GraphMessage; text: string } => x.text !== null)
    .sort((a, b) => Date.parse(a.m.createdDateTime) - Date.parse(b.m.createdDateTime));
  const blocks: string[] = [];
  let length = 0;
  for (const { m, text } of kept) {
    const block = `${authorOf(m)} (${m.createdDateTime}):\n${text}`;
    length += block.length + (blocks.length > 0 ? 2 : 0);
    if (length > MAX_TEXT_CHARS) throw tooLong();
    blocks.push(block);
  }
  return { kept: kept.map((x) => x.m), text: blocks.join('\n\n') };
}

/** The latest change of any message, deletions included. */
const latest = (messages: readonly GraphMessage[]) =>
  new Date(Math.max(...messages.map(changedAt))).toISOString();

/** Reads every page, stopping once the bytes read pass the text limit. */
async function allMessages(s: Session, url: URL, endpoint: string) {
  const messages: GraphMessage[] = [];
  let length = 0;
  for await (const page of graphPages(
    s,
    url,
    endpoint,
    messagePageSchema,
    MESSAGE_LIMIT_BYTES,
    LONG,
  )) {
    for (const m of page.value) {
      length += m.body.content?.length ?? 0;
      if (length > MAX_TEXT_CHARS) throw tooLong();
      messages.push(m);
    }
  }
  return messages;
}

/** BR4.4: a channel thread, root and replies. */
async function fetchThread(
  s: Session,
  externalId: string,
  teamId: string,
  channelId: string,
  rootId: string,
) {
  const root = await orGone(MESSAGES.conversationGone, () =>
    graphGet(
      s,
      graphUrl(path`/teams/${teamId}/channels/${channelId}/messages/${rootId}`),
      'channel.message',
      channelMessageSchema,
      MESSAGE_LIMIT_BYTES,
      LONG,
    ),
  );
  if (root.deletedDateTime) throw notSupported(MESSAGES.conversationGone);
  const replies = await orGone(MESSAGES.conversationGone, () =>
    allMessages(
      s,
      graphUrl(path`/teams/${teamId}/channels/${channelId}/messages/${rootId}/replies`, {
        $top: GRAPH_MESSAGE_PAGE,
      }),
      'channel.replies',
    ),
  );
  const { text } = conversation([root, ...replies]);
  let title = root.subject;
  if (!title) {
    const team = await graphGet(s, graphUrl(path`/teams/${teamId}`), 'team.get', teamSchema);
    const channel = await graphGet(
      s,
      graphUrl(path`/teams/${teamId}/channels/${channelId}`),
      'channel.get',
      channelSchema,
    );
    const start = (messageText(root) ?? '').replace(/\s+/g, ' ').trim().slice(0, TITLE_START);
    title = `${team.displayName ?? teamId} / ${channel.displayName ?? channelId}: ${start}`;
  }
  return {
    ...document(
      externalId,
      'message',
      title,
      root.webUrl,
      authorOf(root),
      latest([root, ...replies]),
    ),
    text,
  };
}

/** BR4.5: one UTC day of a group chat. */
async function fetchChatDay(s: Session, externalId: string, chatId: string, day: string) {
  const chat = await orGone(MESSAGES.conversationGone, () =>
    groupChat(s, `chat:${chatId}`, chatId),
  );
  const start = Date.parse(`${day}T00:00:00.000Z`);
  // Graph filters chat messages only by lastModifiedDateTime: anything created that day was
  // modified at or after its start. shortcut: later days' messages are read and dropped; bound
  // with an upper time when Graph supports filtering on createdDateTime.
  const messages = await orGone(MESSAGES.conversationGone, () =>
    allMessages(
      s,
      graphUrl(path`/chats/${chatId}/messages`, {
        $top: GRAPH_MESSAGE_PAGE,
        $filter: `lastModifiedDateTime gt ${new Date(start - 1).toISOString()}`,
        $orderby: 'lastModifiedDateTime desc',
      }),
      'chat.messages',
    ),
  );
  const ofDay = messages.filter((m) => m.createdDateTime.slice(0, 10) === day);
  const { kept, text } = conversation(ofDay);
  const first = kept[0];
  if (!first) throw notSupported(MESSAGES.chatDayEmpty);
  const members = (chat.members ?? []).map((m) => m.displayName ?? '').filter(Boolean);
  return {
    ...document(
      externalId,
      'message',
      `${chatLabel(chat.topic, members)} ${day}`,
      chat.webUrl,
      authorOf(first),
      latest(ofDay),
    ),
    text,
  };
}

/** The plain transcript type, for tenants where WebVTT's speaker attribution is off. */
const PLAIN_TRANSCRIPT = 'application/vnd.microsoft.graph.transcript+text';

/** BR4.6: a meeting transcript. */
async function fetchTranscript(
  s: Session,
  externalId: string,
  organiserId: string,
  meetingId: string,
  transcriptId: string,
) {
  const base = path`/users/${organiserId}/onlineMeetings/${meetingId}`;
  const transcript = `${base}${path`/transcripts/${transcriptId}`}`;
  const info = await orGone(MESSAGES.transcriptGone, () =>
    graphGet(s, graphUrl(transcript), 'transcript.get', transcriptInfoSchema),
  );
  const content = `${transcript}/content`;
  const text = await orGone(MESSAGES.transcriptGone, async () => {
    try {
      const vtt = await graphText(
        s,
        graphUrl(content, { $format: 'text/vtt' }),
        'transcript.content',
        'text/vtt',
      );
      return vttToText(vtt);
    } catch (error) {
      if (!(isRefusal(error, 403) && error.graphCode === 'SpeakerAttributionNotAllowed'))
        throw error;
      const plain = await graphText(s, graphUrl(content), 'transcript.content', PLAIN_TRANSCRIPT);
      return plain.replace(/\r\n?/g, '\n').trim();
    }
  });
  if (text.length > MAX_TEXT_CHARS) throw tooLong();
  const meeting = await orGone(MESSAGES.transcriptGone, () =>
    graphGet(s, graphUrl(base), 'meeting.get', meetingSchema),
  );
  const organiser = await graphGet(
    s,
    graphUrl(path`/users/${organiserId}`, { $select: 'id,displayName' }),
    'user.get',
    userSchema,
  ).catch((error: unknown) => {
    // A departed organiser leaves the transcript readable, without an author.
    if (isRefusal(error, 404)) return null;
    throw error;
  });
  const title =
    meeting.subject ||
    `Teams meeting ${(meeting.startDateTime ?? info.createdDateTime).slice(0, 10)}`;
  return {
    ...document(
      externalId,
      'transcript',
      title,
      meeting.joinWebUrl,
      organiser?.displayName,
      info.createdDateTime,
    ),
    text,
  };
}

const isDay = (day: string) =>
  !Number.isNaN(Date.parse(`${day}T00:00:00.000Z`)) &&
  new Date(`${day}T00:00:00.000Z`).toISOString().slice(0, 10) === day;

/** BR4.8: one document by its externalId; ids this connector never made are refused. */
export async function fetchDocument(s: Session, externalId: string): Promise<FetchedDocument> {
  const parts = (pattern: RegExp) => pattern.exec(externalId)?.slice(1) ?? [];
  const [driveId, itemId] = parts(/^file:([^:]+):([^:]+)$/);
  if (driveId && itemId) return fetchFile(s, externalId, driveId, itemId);
  // Channel and chat ids contain colons; team, message, user and transcript ids do not.
  const [teamId, channelId, rootId] = parts(/^thread:([^:]+):(.+):([^:]+)$/);
  if (teamId && channelId && rootId) return fetchThread(s, externalId, teamId, channelId, rootId);
  const [chatId, day] = parts(/^chatday:(.+):(\d{4}-\d{2}-\d{2})$/);
  if (chatId && day && isDay(day)) return fetchChatDay(s, externalId, chatId, day);
  const [organiserId, meetingId, transcriptId] = parts(/^meet:([^:]+):(.+):([^:]+)$/);
  if (organiserId && meetingId && transcriptId)
    return fetchTranscript(s, externalId, organiserId, meetingId, transcriptId);
  throw notSupported(MESSAGES.unknownDocument);
}
