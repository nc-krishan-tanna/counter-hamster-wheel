/**
 * U13 export thread (NFR4.15, NFR5.35; security design, Reading the stored zip and Memory): runs a
 * connector's `readExport` inside a worker thread with a capped heap, so running out of memory
 * ends this thread only. It never touches the store: every byte comes from its parent through
 * `read` messages, answered with transferred bytes. Documents go back a page at a time; the
 * next page is built only after the parent's `ack` (one page in flight). Problems are kept here
 * (the first 1000, then counted) and sent with the end message. Messages carry no content beyond
 * documents and problem titles; a failure is `{ type: 'error' }` with nothing else (NFR6.11).
 */
import { isMainThread, parentPort, workerData, type MessagePort } from 'node:worker_threads';
import {
  ExportRefusedError,
  type CallContext,
  type Connector,
  type ExportEntry,
  type ExportFile,
  type FetchedDocument,
} from '@ce/connectors/contract';
import { loadRegistry } from '@ce/connectors/registry';

export const PAGE_LIMITS = {
  maxDocuments: 100,
  /** Characters of text (at most 20 MB as two-byte strings). */
  maxTextChars: 10 * 1024 * 1024,
  /** The page request body: documents' serialised text, escapes included. */
  maxJsonBytes: 30 * 1024 * 1024,
};
const MAX_PROBLEMS = 1000;

export interface ThreadInput {
  kindId: string;
  mode: 'scan' | 'import';
  projectsChosen: string[];
  size: number;
  testConnector: boolean;
}

type ExportDocument = FetchedDocument & { scopeId: string };
type Problem = Extract<ExportEntry, { type: 'problem' }>;
type Project = Extract<ExportEntry, { type: 'project' }>;

export type FromThread =
  | { type: 'read'; id: number; offset: number; length: number }
  | { type: 'page'; documents: ExportDocument[] }
  | {
      type: 'done';
      projects: Omit<Project, 'type'>[];
      summary: { conversations: number; outsideProjects: number };
      problems: Omit<Problem, 'type'>[];
      moreProblems: number;
    }
  | { type: 'refused'; reason: string }
  | { type: 'error' };

export type ToThread = { type: 'bytes'; id: number; bytes: Uint8Array } | { type: 'ack' };

/** An export makes no request: any attempt is a programming error. */
const noRequests: CallContext = {
  fetch: (async () => {
    throw new Error('an export import makes no request');
  }) as typeof fetch,
  signal: new AbortController().signal,
};

export async function runExport(
  port: MessagePort,
  input: ThreadInput,
  o: { connectors?: readonly Connector[]; limits?: Partial<typeof PAGE_LIMITS> } = {},
) {
  const limits = { ...PAGE_LIMITS, ...o.limits };
  const reads = new Map<number, (bytes: Uint8Array) => void>();
  let nextRead = 0;
  let acked: (() => void) | null = null;
  const onMessage = (m: ToThread) => {
    if (m.type === 'bytes') {
      reads.get(m.id)?.(m.bytes);
      reads.delete(m.id);
    } else if (m.type === 'ack') acked?.();
  };
  port.on('message', onMessage);
  const post = (m: FromThread) => port.postMessage(m);

  const file: ExportFile = {
    size: input.size,
    read: (offset, length) =>
      new Promise((resolve) => {
        const id = nextRead++;
        reads.set(id, resolve);
        post({ type: 'read', id, offset, length });
      }),
  };

  try {
    const connectors = o.connectors ?? loadRegistry({ testFlag: input.testConnector }).available;
    const connector = connectors.find((c) => c.manifest.kindId === input.kindId);
    if (!connector?.readExport) throw new Error('connector-unavailable');

    const projects: Omit<Project, 'type'>[] = [];
    const problems: Omit<Problem, 'type'>[] = [];
    let moreProblems = 0;
    let summary = { conversations: 0, outsideProjects: 0 };
    let page: ExportDocument[] = [];
    let text = 0;
    let json = 0;
    const problem = (p: Omit<Problem, 'type'>) => {
      if (problems.length < MAX_PROBLEMS) problems.push(p);
      else moreProblems += 1;
    };
    const flush = async () => {
      if (page.length === 0) return;
      const sent = new Promise<void>((resolve) => (acked = resolve));
      post({ type: 'page', documents: page });
      page = [];
      text = 0;
      json = 0;
      await sent;
      acked = null;
    };

    const entries = connector.readExport(
      { file, mode: input.mode, projectsChosen: input.projectsChosen },
      noRequests,
    );
    for await (const entry of entries) {
      if (entry.type === 'project')
        projects.push({
          scopeId: entry.scopeId,
          label: entry.label,
          conversations: entry.conversations,
        });
      else if (entry.type === 'summary')
        summary = { conversations: entry.conversations, outsideProjects: entry.outsideProjects };
      else if (entry.type === 'problem')
        problem({
          ...(entry.conversationId === undefined ? {} : { conversationId: entry.conversationId }),
          ...(entry.title === undefined ? {} : { title: entry.title }),
          reason: entry.reason,
        });
      else {
        const d = entry.document;
        const chars = d.text?.length ?? 0;
        const bytes = Buffer.byteLength(JSON.stringify(d.text ?? ''));
        if (bytes > limits.maxJsonBytes) {
          problem({ title: d.title.slice(0, 500), reason: 'too-large' });
          continue;
        }
        if (
          page.length >= limits.maxDocuments ||
          text + chars > limits.maxTextChars ||
          json + bytes > limits.maxJsonBytes
        )
          await flush();
        page.push(d);
        text += chars;
        json += bytes;
      }
    }
    await flush();
    post({ type: 'done', projects, summary, problems, moreProblems });
  } catch (error) {
    post(
      error instanceof ExportRefusedError
        ? { type: 'refused', reason: error.reason }
        : { type: 'error' },
    );
  } finally {
    port.off('message', onMessage);
  }
}

// The thin entry: started by the export handler as a `Worker` with `workerData: ThreadInput`.
if (!isMainThread && parentPort && (workerData as { exportThread?: boolean })?.exportThread)
  void runExport(parentPort, workerData as ThreadInput);
