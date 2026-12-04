/**
 * The allow-list logger (security design, Content in logs; NFR6.1, BR7.2). U8 writes one JSON line
 * per event, and the only fields it can carry are ids, kinds, codes, counts and durations: any
 * other key is refused at compile time and dropped at run time. Connector error messages are kept
 * only when they hold nothing but codes, HTTP statuses and retry-after values (`safeMessage`).
 * Shared with the worker (`@ce/api/ingestion/log`).
 */

export const INGESTION_EVENTS = [
  'sync.started',
  'sync.finished',
  'push.accepted',
  'push.rejected',
  'upload.accepted',
  'upload.refused',
  'upload.processed',
  'removal.batch',
  'breaker.opened',
  'breaker.closed',
  'storage.error',
  'job.failed',
] as const;
export type IngestionEvent = (typeof INGESTION_EVENTS)[number];

type Id = string;
type Code = string;

/** Every field a U8 log line may hold (observability design, Logs). */
export interface IngestionLogFields {
  organisationId?: Id;
  connectionId?: Id;
  sourceDocumentId?: Id;
  syncRunId?: Id;
  jobId?: Id;
  kindId?: Code;
  trigger?: Code;
  outcome?: Code;
  code?: Code;
  reason?: Code;
  operation?: Code;
  mediaType?: Code;
  documentsSeen?: number;
  documentsChanged?: number;
  documentsSkipped?: number;
  count?: number;
  durationMs?: number;
}

const ALLOWED = new Set<string>([
  'organisationId',
  'connectionId',
  'sourceDocumentId',
  'syncRunId',
  'jobId',
  'kindId',
  'trigger',
  'outcome',
  'code',
  'reason',
  'operation',
  'mediaType',
  'documentsSeen',
  'documentsChanged',
  'documentsSkipped',
  'count',
  'durationMs',
]);

/** String values are ids or codes: short, no spaces. Anything else is dropped, not logged. */
const SAFE_STRING = /^[A-Za-z0-9._:/@+-]{1,80}$/;

const LEVELS: Partial<Record<IngestionEvent, 'warn' | 'error'>> = {
  'push.rejected': 'warn',
  'upload.refused': 'warn',
  'storage.error': 'error',
  'job.failed': 'error',
};

export type IngestionLog = (event: IngestionEvent, fields?: IngestionLogFields) => void;

export function createIngestionLog(write: (line: Record<string, unknown>) => void): IngestionLog {
  return (event, fields = {}) => {
    const line: Record<string, unknown> = {
      level: LEVELS[event] ?? 'info',
      msg: event,
    };
    for (const [key, value] of Object.entries(fields)) {
      if (!ALLOWED.has(key)) continue;
      if (typeof value === 'number' && Number.isFinite(value)) line[key] = value;
      else if (typeof value === 'string' && SAFE_STRING.test(value)) line[key] = value;
    }
    write(line);
  };
}

/** Vocabulary of a connector message we keep: codes, `HTTP 429`, `retry-after 30s`, joined. */
const TOKEN = String.raw`(?:[a-z][a-z-]{0,39}|HTTP [1-5]\d\d|retry-after \d{1,6}s?)`;
const MESSAGE = new RegExp(`^${TOKEN}(?:[,;] ?${TOKEN}){0,5}$`, 'i');

/** BR7.2: the message when it holds no content, otherwise the code (at most 200 characters). */
export function safeMessage(code: string, message: string | undefined): string {
  if (!message || message.length >= 200 || !MESSAGE.test(message.trim())) return code;
  return message.trim();
}
