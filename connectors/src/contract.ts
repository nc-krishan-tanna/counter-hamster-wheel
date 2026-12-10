/**
 * The connector contract (C4, with U8's additive manifest, push operations, deletions and call
 * context). One definition serves the start-up check (`check.ts`), the TypeScript types and the
 * generated documentation (`docs.ts`), so the three cannot disagree (BR1.3). A connector never
 * touches the database, the API, the keyring or a logger (BR1.4): it gets credentials, scopes,
 * a cursor, and a call context holding the only `fetch` it may use and a timeout signal.
 */
import { z } from 'zod';

export const CONTRACT_VERSION = 1;
export const SUPPORTED_CONTRACT_VERSIONS: readonly number[] = [1];

export const SCOPE_KINDS = ['folder', 'channel', 'meeting', 'project', 'none'] as const;
export const PUSH_MODES = ['none', 'webhook', 'listen'] as const;
/** U12 (C4 change): how a webhook push is set up at the provider. */
export const PUSH_SETUPS = ['api', 'manual'] as const;
/** U12 (C4 change): the most changes one push may carry. */
export const MAX_PUSH_CHANGES = 100;
export const DOCUMENT_KINDS = ['document', 'message', 'transcript', 'export'] as const;
/** BR1.2: the most text one document may carry. */
export const MAX_TEXT_CHARS = 5_000_000;
/** BR3.8: the largest raw file a connector may hand over. */
export const MAX_RAW_BYTES = 25 * 1024 * 1024;
/** U11 BR4.1: raw bytes U8 extracts itself when a document carries no text (NFR6.8). */
export const EXTRACTABLE_MEDIA_TYPES: readonly string[] = [
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
];

export type ScopeKind = (typeof SCOPE_KINDS)[number];
export type PushMode = (typeof PUSH_MODES)[number];
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];

/** C4 errors: the codes a connector throws, and what U8 does with each (BR3.9). */
export const ERROR_CODES = {
  'auth-expired':
    'The credentials were refused or have expired. The connection fails at once and its Admins are told.',
  'rate-limited':
    'The provider asked us to slow down. A passing failure; the next check waits for retryAfterSeconds.',
  unavailable:
    'The provider could not be reached or answered with a server error. A passing failure.',
  timeout: 'The call ran past its time limit. A passing failure.',
  'not-supported':
    'The provider does not offer what was asked (for example a scope type). A passing failure with the message.',
} as const;
export type ConnectorErrorCode = keyof typeof ERROR_CODES;

/** What a connector throws. The message is kept only if it passes U8's log allow-list. */
export class ConnectorError extends Error {
  readonly code: ConnectorErrorCode;
  readonly retryAfterSeconds?: number;
  constructor(code: ConnectorErrorCode, message?: string, retryAfterSeconds?: number) {
    super(message ?? code);
    this.name = 'ConnectorError';
    this.code = code;
    if (retryAfterSeconds !== undefined) this.retryAfterSeconds = retryAfterSeconds;
  }
}

/**
 * U13 (C4 additive change): an uploaded export the connector reads by range only, never as a
 * whole file and never from disk. `read` returns exactly `length` bytes from `offset`.
 */
export interface ExportFile {
  size: number;
  read(offset: number, length: number): Promise<Uint8Array>;
}

/**
 * U13 NFR5.35: the whole export is refused. `reason` is one of the fixed sentences the import
 * report shows; it never holds content from the export (NFR6.11).
 */
export class ExportRefusedError extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(reason);
    this.name = 'ExportRefusedError';
    this.reason = reason;
  }
}

/** Passed to every call: the guarded fetch (https only, no private addresses) and the deadline. */
export interface CallContext {
  fetch: typeof fetch;
  signal: AbortSignal;
}

export type Credentials = Record<string, string>;

export const scopeSelectionSchema = z
  .object({
    scopeId: z.string().min(1).max(400),
    kind: z.enum(['folder', 'channel', 'meeting', 'project']),
    label: z.string().min(1).max(200),
  })
  .strict();
export type ScopeSelection = z.infer<typeof scopeSelectionSchema>;
export type ScopeOption = ScopeSelection;

export const credentialFieldSchema = z
  .object({
    name: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,39}$/),
    label: z.string().min(1).max(80),
    secret: z.boolean(),
  })
  .strict();

/** U13: what an uploaded export file must be (C4 additive change). */
export const exportImportSchema = z
  .object({
    label: z.string().min(1).max(80),
    mediaTypes: z.array(z.string().min(1).max(200)).min(1).max(10),
    maxBytes: z.number().int().positive(),
  })
  .strict();

/** The registry entry's manifest (U8 additive change to C4). */
export const manifestSchema = z
  .object({
    kindId: z
      .string()
      .describe('Lowercase kebab-case, 3 to 40 characters; unique in the registry.'),
    displayName: z
      .string()
      .min(1)
      .max(80)
      .describe('The name Settings shows, at most 80 characters.'),
    contractVersion: z
      .number()
      .int()
      .describe('The contract version the connector was written for.'),
    scopeKinds: z
      .array(z.enum(SCOPE_KINDS))
      .min(1)
      .describe(
        'What the Admin chooses for this kind: folder, channel, meeting, project, or none.',
      ),
    credentialFields: z
      .array(credentialFieldSchema)
      .max(20)
      .describe('What Settings asks for: { name, label, secret } each; may be empty.'),
    pushMode: z
      .enum(PUSH_MODES)
      .describe(
        'none; webhook (the provider calls our public address); listen (the worker keeps a connection open).',
      ),
    pushSetup: z
      .enum(PUSH_SETUPS)
      .optional()
      .describe(
        'U12: api (subscribe sets the push up; the default) or manual (the Admin pastes the push address into the provider; 600 pushes a minute per address).',
      ),
    exportImport: exportImportSchema
      .optional()
      .describe(
        'U13: { label, mediaTypes, maxBytes } when people may upload export files to a connection of this kind; needs readExport.',
      ),
  })
  .strict();
export type Manifest = z.infer<typeof manifestSchema>;

const isDate = (value: string) =>
  !Number.isNaN(Date.parse(value)) && /^\d{4}-\d{2}-\d{2}T/.test(value);

/** BR1.2 run-time check: a document that fails it is skipped as `contract-violation`. */
export const fetchedDocumentSchema = z
  .object({
    externalId: z
      .string()
      .min(1)
      .max(400)
      .describe("The provider's id, opaque, at most 400 characters."),
    kind: z.enum(DOCUMENT_KINDS).describe('document, message, transcript or export.'),
    title: z
      .string()
      .max(500)
      .describe('At most 500 characters; a blank title is stored as the external id.'),
    url: z.string().max(2000).nullish().describe('Link to the original, at most 2,000 characters.'),
    author: z.string().max(200).nullish().describe('At most 200 characters.'),
    sourceTimestamp: z
      .string()
      .refine(isDate, 'an ISO 8601 date and time')
      .describe('When it was last saved at the source, ISO 8601 with a time.'),
    text: z
      .string()
      .max(MAX_TEXT_CHARS)
      .optional()
      .describe(
        'The plain text, at most 5,000,000 characters; empty text is skipped. Optional only with raw PDF, DOCX, PPTX or XLSX bytes, which U8 extracts.',
      ),
    raw: z
      .instanceof(Uint8Array)
      .optional()
      .describe('The original bytes, at most 25 MB; stored only under the keep-raw policy.'),
    mediaType: z.string().max(200).optional().describe('The media type of the raw bytes.'),
  })
  .strict()
  .refine(
    (d) =>
      d.text !== undefined ||
      (d.raw !== undefined && EXTRACTABLE_MEDIA_TYPES.includes(d.mediaType ?? '')),
    { message: 'text, or raw bytes of an extractable media type', path: ['text'] },
  );
export type FetchedDocument = z.infer<typeof fetchedDocumentSchema>;

/** One entry of a `listChanges` page: something changed, or was deleted (U8 additive change). */
export type Change =
  | { type: 'upsert'; externalId: string; scopeId: string }
  | { type: 'delete'; externalId: string; scopeId?: string };

export interface ChangePage {
  changes: Change[];
  /** The opaque position to resume from (at most 4,000 characters); null means unchanged. */
  nextCursor: string | null;
  hasMore: boolean;
}

/** A `Change` as data, for checking what a push carries (U12 BR5.7). */
export const changeSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('upsert'),
      externalId: z.string().min(1).max(400),
      scopeId: z.string().min(1).max(400),
    })
    .strict(),
  z
    .object({
      type: z.literal('delete'),
      externalId: z.string().min(1).max(400),
      scopeId: z.string().min(1).max(400).optional(),
    })
    .strict(),
]);

export interface PushVerification {
  valid: boolean;
  /** When the provider asks for a handshake, what to answer it with. */
  challengeResponse?: { status: number; contentType: string; body: string };
  /** U12: what the push says changed (at most 100), applied by the next sync before `listChanges`. */
  changes?: Change[];
}

/**
 * U13: what `readExport` yields. A scan yields projects; an import yields documents (each with
 * the project scope it belongs to) and problems. Both end with one summary. Never a deletion.
 */
export type ExportEntry =
  | { type: 'project'; scopeId: string; label: string; conversations: number }
  | { type: 'document'; document: FetchedDocument & { scopeId: string } }
  | { type: 'problem'; conversationId?: string; title?: string; reason: string }
  | { type: 'summary'; conversations: number; outsideProjects: number };

export interface Connector {
  manifest: Manifest;
  describeScopes(credentials: Credentials, ctx: CallContext): Promise<ScopeOption[]>;
  /** U13: a null account for a connection that only imports export files (BR6.2). */
  testConnection(
    credentials: Credentials,
    ctx: CallContext,
  ): Promise<{ externalAccountId: string | null }>;
  listChanges(
    input: {
      credentials: Credentials;
      scopes: ScopeSelection[];
      cursor: string | null;
      pageSize: number;
    },
    ctx: CallContext,
  ): Promise<ChangePage>;
  fetchDocument(
    input: { credentials: Credentials; externalId: string },
    ctx: CallContext,
  ): Promise<FetchedDocument>;
  subscribe?(
    input: { credentials: Credentials; scopes: ScopeSelection[]; callbackUrl: string },
    ctx: CallContext,
  ): Promise<{ subscriptionId: string; expiresAt: string | null; secret: string }>;
  renew?(
    input: { credentials: Credentials; subscriptionId: string },
    ctx: CallContext,
  ): Promise<{ expiresAt: string | null }>;
  unsubscribe?(
    input: { credentials: Credentials; subscriptionId: string },
    ctx: CallContext,
  ): Promise<void>;
  verifyPush?(input: {
    headers: Record<string, string>;
    /** The push address's query string (U11: Graph's `validationToken`), at most 10 keys. */
    query: Record<string, string>;
    body: Uint8Array;
    secret: string;
  }): Promise<PushVerification>;
  listen?(
    input: { credentials: Credentials; scopes: ScopeSelection[]; onChange: () => void },
    ctx: CallContext,
  ): Promise<void>;
  /** U13: reads an uploaded export; throws `ExportRefusedError` when the whole file is refused. */
  readExport?(
    input: { file: ExportFile; mode: 'scan' | 'import'; projectsChosen?: string[] },
    ctx: CallContext,
  ): AsyncIterable<ExportEntry>;
}

export type OperationName = Exclude<keyof Connector, 'manifest'>;

/** Every operation: when it is required, its time limit (BR3.9) and what it does. */
export const OPERATIONS: readonly {
  name: OperationName;
  requiredWhen: 'always' | 'webhook' | 'listen' | 'exportImport';
  timeoutSeconds: number | null;
  signature: string;
  description: string;
}[] = [
  {
    name: 'describeScopes',
    requiredWhen: 'always',
    timeoutSeconds: 30,
    signature: '(credentials, ctx) -> ScopeOption[]',
    description: 'Lists the folders, channels, meetings or projects the Admin may choose.',
  },
  {
    name: 'testConnection',
    requiredWhen: 'always',
    timeoutSeconds: 30,
    signature: '(credentials, ctx) -> { externalAccountId }',
    description:
      "Checks the credentials and returns the provider's tenant or workspace id; a connection is saved only after it passes.",
  },
  {
    name: 'listChanges',
    requiredWhen: 'always',
    timeoutSeconds: 60,
    signature:
      '({ credentials, scopes, cursor, pageSize }, ctx) -> { changes, nextCursor, hasMore }',
    description:
      'Lists what changed or was deleted in the chosen scopes since the cursor, one page at a time; a null cursor means a full listing.',
  },
  {
    name: 'fetchDocument',
    requiredWhen: 'always',
    timeoutSeconds: 60,
    signature: '({ credentials, externalId }, ctx) -> FetchedDocument',
    description: 'Returns one document with its text, and optionally its raw bytes.',
  },
  {
    name: 'subscribe',
    requiredWhen: 'webhook',
    timeoutSeconds: 30,
    signature:
      '({ credentials, scopes, callbackUrl }, ctx) -> { subscriptionId, expiresAt, secret }',
    description: 'Asks the provider to call callbackUrl when the chosen scopes change.',
  },
  {
    name: 'renew',
    requiredWhen: 'webhook',
    timeoutSeconds: 30,
    signature: '({ credentials, subscriptionId }, ctx) -> { expiresAt }',
    description:
      'Extends a subscription that is about to expire. Throwing not-supported means "subscribe afresh": the worker unsubscribes the old one and subscribes again with a new callback address.',
  },
  {
    name: 'unsubscribe',
    requiredWhen: 'webhook',
    timeoutSeconds: 30,
    signature: '({ credentials, subscriptionId }, ctx) -> void',
    description: 'Ends a subscription, before the credentials are deleted.',
  },
  {
    name: 'verifyPush',
    requiredWhen: 'webhook',
    timeoutSeconds: null,
    signature: '({ headers, query, body, secret }) -> { valid, challengeResponse? }',
    description:
      "Checks a provider's call to the push address, and answers its handshake when it asks; no network call.",
  },
  {
    name: 'listen',
    requiredWhen: 'listen',
    timeoutSeconds: null,
    signature: '({ credentials, scopes, onChange }, ctx) -> void',
    description:
      'Keeps an outgoing connection open until ctx.signal ends the stretch, calling onChange when content changes.',
  },
  {
    name: 'readExport',
    requiredWhen: 'exportImport',
    timeoutSeconds: null,
    signature: '({ file: { size, read(offset, length) }, mode, projectsChosen? }, ctx) -> entries',
    description:
      'U13: reads an uploaded export by range. scan yields the projects found; import yields documents of the chosen projects and problems; both end with a summary. Throws ExportRefusedError to refuse the whole file.',
  },
];

export interface FieldDoc {
  name: string;
  description: string;
}

const fieldsOf = (schema: z.ZodObject): FieldDoc[] =>
  Object.entries(schema.shape).map(([name, field]) => ({
    name,
    description: (field as z.ZodType).description ?? '',
  }));

export const manifestFields = () => fieldsOf(manifestSchema);
export const documentFields = () => fieldsOf(fetchedDocumentSchema);
