/**
 * U13 made-up ChatGPT exports (unit-test instructions, Test data): conversations in the documented
 * export layout (a `mapping` tree of nodes, `current_node`, `gizmo_id` `g-p-…` for a project),
 * with regenerated branches, images and files on request, and their `conversations.json` or
 * shards as parts. Every id, title and message is invented here; no real export is used.
 */
import { writeZip, type BuiltZip, type ZipEntrySpec } from './zip-writer.ts';

export const CONTENT_MARKER = 'U13-MARKER-DO-NOT-LEAK';
export const PATH_MARKER = 'U13-PATH-MARKER';

export interface MessageSpec {
  role: 'user' | 'assistant' | 'system' | 'tool';
  /** Text parts; an object part is written as is (an image pointer, say). */
  parts?: (string | Record<string, unknown>)[];
  /** Seconds since 1970 (fractions allowed); null for no time. */
  time: number | null;
  id?: string;
  attachments?: { name: string }[];
  /** Replaces the whole message object (to plant an unreadable one). */
  raw?: unknown;
}

export interface ConversationSpec {
  id?: string | null;
  title?: string | null;
  /** The project id (`g-p-…`); null or absent for a conversation outside every project. */
  project?: string | null;
  messages: MessageSpec[];
  /** Messages hung off the first message as an abandoned (regenerated) branch. */
  abandoned?: MessageSpec[];
  /** Drop the mapping or the current node (missing-messages). */
  noMapping?: boolean;
  noCurrentNode?: boolean;
}

export type ExportConversation = Record<string, unknown>;

let seq = 0;
const nodeId = () => `node-${(seq += 1).toString().padStart(6, '0')}`;

function message(m: MessageSpec, id: string) {
  if ('raw' in m) return m.raw;
  return {
    id,
    author: { role: m.role, name: null, metadata: {} },
    create_time: m.time,
    update_time: null,
    content: { content_type: 'text', parts: m.parts ?? [] },
    status: 'finished_successfully',
    metadata: m.attachments ? { attachments: m.attachments } : {},
    recipient: 'all',
  };
}

/** One conversation in the export's shape: root, a system node, then the messages in a chain. */
export function conversation(spec: ConversationSpec): ExportConversation {
  const mapping: Record<
    string,
    { id: string; message: unknown; parent: string | null; children: string[] }
  > = {};
  const root = nodeId();
  mapping[root] = { id: root, message: null, parent: null, children: [] };
  const system = nodeId();
  mapping[system] = {
    id: system,
    message: message({ role: 'system', parts: [''], time: null }, system),
    parent: root,
    children: [],
  };
  mapping[root]!.children.push(system);
  let parent = system;
  let firstMessage: string | null = null;
  for (const m of spec.messages) {
    const id = m.id ?? nodeId();
    mapping[id] = { id, message: message(m, id), parent, children: [] };
    mapping[parent]!.children.push(id);
    parent = id;
    firstMessage ??= id;
  }
  let branchParent = firstMessage ?? system;
  for (const m of spec.abandoned ?? []) {
    const id = m.id ?? nodeId();
    mapping[id] = { id, message: message(m, id), parent: branchParent, children: [] };
    mapping[branchParent]!.children.push(id);
    branchParent = id;
  }
  const out: ExportConversation = {
    title: spec.title === undefined ? 'Generated conversation' : spec.title,
    create_time: spec.messages[0]?.time ?? 1765270800,
    update_time: spec.messages.at(-1)?.time ?? 1765270800,
    ...(spec.noMapping ? {} : { mapping }),
    moderation_results: [],
    ...(spec.noCurrentNode ? {} : { current_node: parent }),
    plugin_ids: null,
    conversation_id: spec.id ?? null,
    gizmo_id: spec.project ?? null,
    is_archived: false,
    ...(spec.id === null ? {} : { id: spec.id ?? `conv-${nodeId()}` }),
  };
  return out;
}

/** A short chat in a project: one user message and one answer, a minute apart. */
export function chat(
  id: string,
  project: string | null,
  o: { at?: number; title?: string; text?: string } = {},
): ExportConversation {
  const at = o.at ?? Date.UTC(2026, 11, 1, 10) / 1000;
  return conversation({
    id,
    title: o.title ?? `Generated chat ${id}`,
    project,
    messages: [
      { role: 'user', parts: [o.text ?? `Generated question in ${id}`], time: at },
      { role: 'assistant', parts: [`Generated answer in ${id}`], time: at + 60 },
    ],
  });
}

/** `conversations.json` (or one shard) as parts: `[`, the conversations comma-separated, `]`. */
export function listParts(items: readonly (ExportConversation | Buffer)[]): Buffer[] {
  const parts: Buffer[] = [Buffer.from('[')];
  items.forEach((item, i) => {
    if (i > 0) parts.push(Buffer.from(','));
    parts.push(Buffer.isBuffer(item) ? item : Buffer.from(JSON.stringify(item)));
  });
  parts.push(Buffer.from(']'));
  return parts;
}

/** An export zip: one `conversations.json`, or `shards` files `conversations-000.json`, …. */
export function exportZip(
  conversations: readonly ExportConversation[],
  o: { shards?: number; method?: 0 | 8; extra?: ZipEntrySpec[]; zip64?: boolean } = {},
): BuiltZip {
  const entries: ZipEntrySpec[] = [...(o.extra ?? [])];
  if (!o.shards)
    entries.push({ name: 'conversations.json', data: listParts(conversations), method: o.method });
  else
    for (let s = 0; s < o.shards; s += 1)
      entries.push({
        name: `conversations-${s.toString().padStart(3, '0')}.json`,
        data: listParts(conversations.filter((_, i) => i % o.shards! === s)),
        method: o.method,
      });
  entries.push({ name: 'user.json', data: Buffer.from('{"id":"user-generated"}') });
  return writeZip(entries, { zip64: o.zip64 });
}
