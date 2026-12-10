/**
 * U13 `readExport` (BR2.2, BR3.2, BR3.3, BR5.2, BR5.3, NFR6.12): one pass over the export's
 * conversation files. Scan counts conversations per project; import hands over the chosen
 * projects' days as documents, with problems. Conversations outside them are only counted, and
 * no deletion is ever yielded. Problem entries carry codes, ids and (only there) titles.
 */
import { ExportRefusedError, type ExportEntry, type ExportFile } from '../../contract.ts';
import { CONVERSATION_ID, conversationDays } from '../day.ts';
import { readConversations, type ParsedItem } from './conversations.ts';
import { openExport } from './zip.ts';

/** A project conversation's `gizmo_id` (a custom GPT's starts `g-` without `p-`). */
const PROJECT_ID = /^g-p-[A-Za-z0-9_-]{1,200}$/;
export const MAX_PROJECTS = 500;
export const NO_PROJECTS = 'this export has no ChatGPT project conversations';
const MAX_TITLE = 500;

async function* everyConversation(file: ExportFile): AsyncGenerator<ParsedItem> {
  const zip = await openExport(file);
  try {
    for (const name of zip.shards) yield* readConversations(await zip.open(name), name);
  } finally {
    zip.close();
  }
}

const field = (value: unknown, re?: RegExp) =>
  typeof value === 'string' && (!re || re.test(value)) ? value : undefined;

/** The conversation's project scope, or undefined when it has none readable (fail closed). */
function scopeOf(item: ParsedItem) {
  const raw =
    item.kind === 'too-large'
      ? item.project
      : (item.value as { gizmo_id?: unknown } | null)?.gizmo_id;
  const id = field(raw, PROJECT_ID);
  return id === undefined ? undefined : `project:${id}`;
}

function who(item: ParsedItem) {
  const v =
    item.kind === 'too-large' ? item : ((item.value ?? {}) as { id?: unknown; title?: unknown });
  const conversationId = field(v.id, CONVERSATION_ID);
  const title = field(v.title)?.slice(0, MAX_TITLE);
  return {
    ...(conversationId === undefined ? {} : { conversationId }),
    ...(title === undefined ? {} : { title }),
  };
}

export async function* readExport(input: {
  file: ExportFile;
  mode: 'scan' | 'import';
  projectsChosen?: string[];
}): AsyncGenerator<ExportEntry> {
  let conversations = 0;
  let outsideProjects = 0;

  if (input.mode === 'scan') {
    const counts = new Map<string, number>();
    for await (const item of everyConversation(input.file)) {
      conversations += 1;
      const scopeId = scopeOf(item);
      if (scopeId === undefined) outsideProjects += 1;
      else counts.set(scopeId, (counts.get(scopeId) ?? 0) + 1);
    }
    if (counts.size === 0) throw new ExportRefusedError(NO_PROJECTS);
    const found = [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
    for (const [scopeId, n] of found.slice(0, MAX_PROJECTS))
      // An export does not name its projects: the label is made from the id.
      yield { type: 'project', scopeId, label: `Project ${scopeId.slice(-8)}`, conversations: n };
    yield { type: 'summary', conversations, outsideProjects };
    return;
  }

  const chosen = new Set(input.projectsChosen ?? []);
  for await (const item of everyConversation(input.file)) {
    conversations += 1;
    const scopeId = scopeOf(item);
    if (scopeId === undefined || !chosen.has(scopeId)) {
      outsideProjects += 1;
      continue;
    }
    if (item.kind === 'too-large') {
      yield { type: 'problem', ...who(item), reason: 'too-large' };
      continue;
    }
    const { documents, problems } = conversationDays(item.value, scopeId);
    for (const document of documents) yield { type: 'document', document };
    for (const reason of problems) yield { type: 'problem', ...who(item), reason };
  }
  yield { type: 'summary', conversations, outsideProjects };
}
