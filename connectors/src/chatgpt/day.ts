/**
 * U13 BR4.1, BR4.2: one conversation from a ChatGPT export becomes one document per UTC day,
 * built the same canonical way every time. Only the current branch is read (from `current_node`
 * up through parents to the root, then reversed); abandoned and regenerated branches never are.
 */
import { MAX_TEXT_CHARS, type FetchedDocument } from '../contract.ts';

export type DayProblem =
  'missing-id' | 'missing-messages' | 'unreadable-message' | 'bad-time' | 'empty';

export type DayDocument = FetchedDocument & { scopeId: string; text: string };

/** BR4.1: the conversation id kept in ids and links. */
export const CONVERSATION_ID = /^[A-Za-z0-9_-]{1,200}$/;
const MAX_TITLE = 500;
const CUT = '\n[cut]';

interface Line {
  at: number;
  id: string;
  text: string;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** BR4.2: LF line endings, no trailing spaces, NFC, no control characters but tab and LF. */
export function canonicalText(raw: string) {
  return raw
    .replace(/\r\n?/g, '\n')
    .normalize('NFC')
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '')
    .replace(/[ \t]+$/gm, '');
}

/** One message's text: its parts joined with LF, an image as `[image]`, files as `[file: name]`. */
function messageText(content: Record<string, unknown>, metadata: unknown): string {
  const out: string[] = [];
  const parts = Array.isArray(content.parts)
    ? content.parts
    : typeof content.text === 'string'
      ? [content.text]
      : [];
  for (const part of parts) {
    if (typeof part === 'string') out.push(part);
    else if (isObject(part) && String(part.content_type ?? '').includes('image'))
      out.push('[image]');
  }
  const attachments =
    isObject(metadata) && Array.isArray(metadata.attachments) ? metadata.attachments : [];
  for (const a of attachments)
    if (isObject(a) && typeof a.name === 'string' && a.name.trim()) out.push(`[file: ${a.name}]`);
  return out.join('\n');
}

function cut(text: string) {
  return text.length <= MAX_TEXT_CHARS ? text : text.slice(0, MAX_TEXT_CHARS - CUT.length) + CUT;
}

function titleFor(title: unknown, day: string) {
  const suffix = ` (${day})`;
  const base = typeof title === 'string' && title.trim() ? title.trim() : 'Untitled conversation';
  return base.slice(0, MAX_TITLE - suffix.length) + suffix;
}

/**
 * The documents a conversation gives, one per UTC day, and the problems met on the way (each
 * reason at most once). `scopeId` is the project the conversation belongs to.
 */
export function conversationDays(
  conversation: unknown,
  scopeId: string,
): { documents: DayDocument[]; problems: DayProblem[] } {
  const problems = new Set<DayProblem>();
  const done = () => ({ documents: [], problems: [...problems] });
  if (!isObject(conversation)) return (problems.add('missing-messages'), done());
  const id = conversation.id ?? conversation.conversation_id;
  if (typeof id !== 'string' || !CONVERSATION_ID.test(id))
    return (problems.add('missing-id'), done());
  const mapping = conversation.mapping;
  const current = conversation.current_node;
  if (!isObject(mapping) || typeof current !== 'string' || !isObject(mapping[current]))
    return (problems.add('missing-messages'), done());

  // The current branch, root first; a cycle or a missing parent ends the walk.
  const branch: [string, Record<string, unknown>][] = [];
  const seen = new Set<string>();
  for (let at: unknown = current; typeof at === 'string' && !seen.has(at);) {
    const node = mapping[at];
    if (!isObject(node)) break;
    seen.add(at);
    branch.push([at, node]);
    at = node.parent;
  }
  branch.reverse();

  const lines: Line[] = [];
  for (const [nodeId, node] of branch) {
    const m = node.message;
    if (m === null || m === undefined) continue;
    if (!isObject(m) || !isObject(m.author) || !isObject(m.content)) {
      problems.add('unreadable-message');
      continue;
    }
    const role = m.author.role;
    if (role !== 'user' && role !== 'assistant') continue;
    const time = m.create_time;
    // 8.64e12 s is the last instant a JS Date can hold; beyond it toISOString throws.
    if (typeof time !== 'number' || !Number.isFinite(time) || time <= 0 || time > 8.64e12) {
      problems.add('bad-time');
      continue;
    }
    const text = messageText(m.content, m.metadata);
    if (!text.trim()) continue;
    lines.push({
      at: Math.floor(time),
      id: typeof m.id === 'string' ? m.id : nodeId,
      text: `${role === 'user' ? 'User' : 'ChatGPT'}: ${text}`,
    });
  }
  lines.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const days = new Map<string, Line[]>();
  for (const line of lines) {
    const day = new Date(line.at * 1000).toISOString().slice(0, 10);
    const list = days.get(day);
    if (list) list.push(line);
    else days.set(day, [line]);
  }
  const documents: DayDocument[] = [];
  for (const [day, dayLines] of days) {
    const latest = dayLines[dayLines.length - 1] as Line;
    const text = cut(canonicalText(dayLines.map((l) => l.text).join('\n')));
    if (!text.trim()) continue;
    documents.push({
      externalId: `conv:${id}:${day}`,
      scopeId,
      kind: 'transcript',
      title: titleFor(conversation.title, day),
      url: `https://chatgpt.com/c/${id}`,
      sourceTimestamp: new Date(latest.at * 1000).toISOString(),
      text,
    });
  }
  if (documents.length === 0) problems.add('empty');
  return { documents, problems: [...problems] };
}
