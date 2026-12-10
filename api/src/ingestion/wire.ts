/**
 * The `/internal/ingestion/*` bodies and answers (functional spec, Where each part runs): one zod
 * definition, checked by api's routes and typed for the worker's client
 * (`@ce/api/ingestion/wire`). Bodies are strict: an unknown field is refused. Nothing here carries
 * content except `excerptIndex` (offsets and hashes) and the metadata a document already has.
 */
import { z } from 'zod';
import type { Change } from '@ce/connectors/contract';

const uuid = z.uuid();
const key = z.string().min(1).max(600);
const code = z.string().regex(/^[a-z][a-z0-9-]{0,59}$/);
const count = z.number().int().min(0);
/** U13 entities ExportImport.counts and one problem entry (a title only, never message text). */
const exportCounts = z
  .object({
    conversations: count,
    imported: count,
    unchanged: count,
    skipped: count,
    outsideProjects: count,
  })
  .strict();
const exportProblem = z
  .object({
    conversationId: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,200}$/)
      .optional(),
    title: z.string().max(500).optional(),
    reason: code,
  })
  .strict();

export const SYNC_TRIGGERS = [
  'scheduled',
  'push',
  'sync-now',
  'first-run',
  'continuation',
  // U13 BR6.4: the run an export import commits through (never a `connection.sync` job).
  'export',
] as const;
export const syncJobPayload = z
  .object({ connectionId: uuid, trigger: z.enum(SYNC_TRIGGERS) })
  .strict();
export type SyncJobPayload = z.infer<typeof syncJobPayload>;

export const startBody = z
  .object({
    trigger: z.enum(SYNC_TRIGGERS),
    /** U13: the import an `export` run is for (required with that trigger, refused without). */
    exportImportId: uuid.optional(),
  })
  .strict()
  .refine((b) => (b.trigger === 'export') === (b.exportImportId !== undefined), {
    message: 'exportImportId goes with the export trigger only',
    path: ['exportImportId'],
  });

export type StartAnswer =
  | { action: 'skip'; reason: string }
  | { action: 'busy' }
  | {
      action: 'run';
      syncRunId: string;
      kindId: string;
      scopes: { scopeId: string; kind: string; label: string }[];
      cursor: string | null;
      sealedCredentials: {
        keyVersion: number;
        nonce: string;
        ciphertext: string;
        authTag: string;
      } | null;
      /**
       * U12 BR5.7: the pending push changes received at or before the claim, oldest first (at most
       * 1,000), and the claim time to send back with `finish`. Absent when there are none.
       */
      pushChanges?: Change[];
      pushChangesUpTo?: string;
    };

const metadata = z
  .object({
    kind: z.enum(['document', 'message', 'transcript', 'export']),
    title: z.string().min(1).max(500),
    url: z.string().max(2000).nullable(),
    author: z.string().max(200).nullable(),
    sourceTimestamp: z.iso.datetime({ offset: true }),
  })
  .strict();
export type WireMetadata = z.infer<typeof metadata>;

export const pageCheckBody = z
  .object({
    entries: z
      .array(
        z.union([
          z.object({ externalId: z.string().min(1).max(400), deleted: z.literal(true) }).strict(),
          z
            .object({
              externalId: z.string().min(1).max(400),
              contentHash: z.string().regex(/^[0-9a-f]{64}$/),
              hasRaw: z.boolean(),
            })
            .strict(),
        ]),
      )
      .max(500),
  })
  .strict();
export type PageCheckBody = z.infer<typeof pageCheckBody>;

export type PageCheckAnswer = {
  entries: (
    | { externalId: string; action: 'delete' }
    | { externalId: string; action: 'unchanged'; sourceDocumentId: string }
    | {
        externalId: string;
        action: 'store';
        sourceDocumentId: string;
        textKey: string;
        rawKey: string | null;
      }
  )[];
};

const excerpt = z
  .object({ start: z.number().int().min(0), end: z.number().int().min(0), hash: z.string() })
  .strict();

export const pageCommitBody = z
  .object({
    entries: z
      .array(
        z.union([
          z
            .object({
              externalId: z.string().min(1).max(400),
              action: z.literal('delete'),
            })
            .strict(),
          z
            .object({
              externalId: z.string().min(1).max(400),
              action: z.literal('unchanged'),
              sourceDocumentId: uuid,
              scopeId: z.string().max(400).nullable(),
              metadata,
            })
            .strict(),
          z
            .object({
              externalId: z.string().min(1).max(400),
              action: z.literal('store'),
              sourceDocumentId: uuid,
              scopeId: z.string().max(400).nullable(),
              metadata,
              contentHash: z.string().regex(/^[0-9a-f]{64}$/),
              textKey: key,
              rawKey: key.nullable(),
              excerptIndex: z.array(excerpt),
              textLength: z.number().int().min(1).max(5_000_000),
              mediaType: z.string().max(200).nullable(),
              byteSize: z.number().int().min(0).nullable(),
            })
            .strict(),
        ]),
      )
      .max(500),
    nextCursor: z.string().max(4000).nullable(),
  })
  .strict();
export type PageCommitBody = z.infer<typeof pageCommitBody>;

export const finishBody = z
  .object({
    documentsSeen: z.number().int().min(0),
    documentsFetched: z.number().int().min(0),
    documentsChanged: z.number().int().min(0),
    documentsSkipped: z.number().int().min(0),
    /** Skipped documents by code, for the skipped metric. */
    skippedCodes: z.record(code, z.number().int().min(0)).default({}),
    failure: z
      .object({
        kind: z.enum(['access', 'passing', 'connector-unavailable']),
        code,
        message: z.string().max(500),
        retryAfterSeconds: z.number().int().min(0).max(86_400).optional(),
      })
      .strict()
      .nullable(),
    continue: z.boolean(),
    /** Worker-reported object-store failures, so api's alert sees them (infrastructure Minors). */
    storageErrors: z.number().int().min(0).default(0),
    durationMs: z.number().int().min(0).optional(),
    /** U12 BR5.7: the start answer's `pushChangesUpTo`; those rows are cleared on a finish without failure. */
    pushChangesUpTo: z.iso.datetime().optional(),
    /** U13 BR5.3, BR6.4: an export run's counts and problems, written to its import. */
    exportImport: z
      .object({
        counts: exportCounts,
        problems: z.array(exportProblem).max(1_000),
        moreProblems: z.number().int().min(0),
      })
      .strict()
      .optional(),
  })
  .strict();
export type FinishBody = z.input<typeof finishBody>;

export type FinishAnswer = {
  outcome: 'ok' | 'partial' | 'failed';
  health: string;
  /** U13: the status an export run's import moved to, when this finish moved it. */
  exportStatus?: 'done' | 'failed';
};

// ---------- U13 exports ----------

export const exportJobPayload = z.object({ exportImportId: uuid }).strict();

/** What the worker does for `export.scan` and `export.import`. */
export type ExportTaskAnswer =
  | { action: 'skip'; reason: string }
  | {
      action: 'run';
      status: 'scanning' | 'choosing' | 'importing';
      connectionId: string;
      kindId: string;
      objectKey: string;
      sizeBytes: number;
      projectsChosen: string[];
    };

/** A fixed sentence from U13's list: never content from the export (NFR6.11). */
const reason = z.string().min(1).max(500);
const exportProject = z
  .object({
    scopeId: z.string().regex(/^project:g-p-[A-Za-z0-9_-]{1,200}$/),
    label: z.string().min(1).max(200),
    conversations: z.number().int().min(1),
  })
  .strict();

export const scanResultBody = z.discriminatedUnion('outcome', [
  z
    .object({ outcome: z.literal('choosing'), projects: z.array(exportProject).min(1).max(500) })
    .strict(),
  z.object({ outcome: z.literal('refused'), reason }).strict(),
]);
export type ScanResultBody = z.infer<typeof scanResultBody>;

export const exportFailBody = z.object({ reason }).strict();

// ---------- push (W6) ----------

export const pushSetupJobPayload = z
  .object({ connectionId: uuid, remove: z.boolean().optional() })
  .strict();
export const listenJobPayload = z.object({ connectionId: uuid }).strict();

export const pushSetupBody = z.object({ remove: z.boolean() }).strict();

type Sealed = NonNullable<Extract<StartAnswer, { action: 'run' }>['sealedCredentials']>;
type Scope = { scopeId: string; kind: string; label: string };

/** What the worker does for `connection.push-setup`; api decides, so the worker holds no state. */
export type PushSetupAnswer =
  | { action: 'skip'; reason: string }
  | {
      action: 'subscribe';
      kindId: string;
      scopes: Scope[];
      sealedCredentials: Sealed | null;
      callbackUrl: string;
      pushToken: string;
    }
  | {
      action: 'renew';
      kindId: string;
      sealedCredentials: Sealed | null;
      subscriptionId: string;
      /** U10 BR5.7: what a fresh subscribe needs when the connector cannot renew. */
      scopes: Scope[];
      callbackUrl: string;
      pushToken: string;
    }
  | {
      action: 'unsubscribe';
      kindId: string;
      sealedCredentials: Sealed | null;
      subscriptionId: string | null;
    };

const sealedJson = z
  .object({
    keyVersion: z.number().int().min(1),
    nonce: z.string().max(100),
    ciphertext: z.string().max(10_000),
    authTag: z.string().max(100),
  })
  .strict();

const pushTokenField = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

export const pushRecordBody = z.discriminatedUnion('status', [
  z
    .object({
      status: z.literal('subscribed'),
      pushToken: pushTokenField,
      subscriptionId: z.string().min(1).max(400),
      expiresAt: z.iso.datetime({ offset: true }).nullable(),
      sealedSecret: sealedJson,
    })
    .strict(),
  z
    .object({
      status: z.literal('renewed'),
      expiresAt: z.iso.datetime({ offset: true }).nullable(),
      /** U11: the pending token api handed out with this renewal. */
      pushToken: pushTokenField.optional(),
    })
    .strict(),
  z.object({ status: z.literal('failed'), code, pushToken: pushTokenField.optional() }).strict(),
  z.object({ status: z.literal('removed') }).strict(),
]);
export type PushRecordBody = z.infer<typeof pushRecordBody>;

export type ListenerAnswer =
  | { action: 'skip'; reason: string }
  | { action: 'busy' }
  | { action: 'run'; kindId: string; scopes: Scope[]; sealedCredentials: Sealed | null };

export const syncRequestBody = z.object({ trigger: z.literal('push') }).strict();

// ---------- uploads (W8) ----------

export const UNREADABLE_REASONS = [
  'empty',
  'no-text',
  'password-protected',
  'damaged',
  'too-much-text',
  'unsupported-type',
] as const;

export const uploadJobPayload = z.object({ sourceDocumentId: uuid }).strict();

/** What the worker does for `upload.process`: the keys api assigned, or nothing. */
export type UploadTaskAnswer =
  | { action: 'skip' }
  /** `mediaType` as judged at intake: the label of the worker's extraction timing. */
  | { action: 'run'; objectKey: string; textKey: string; mediaType: string };

export const uploadResultBody = z.discriminatedUnion('outcome', [
  z
    .object({
      outcome: z.literal('readable'),
      contentHash: z.string().regex(/^[0-9a-f]{64}$/),
      textKey: key,
      excerptIndex: z.array(excerpt),
      textLength: z.number().int().min(1).max(5_000_000),
    })
    .strict(),
  z.object({ outcome: z.literal('unreadable'), reason: z.enum(UNREADABLE_REASONS) }).strict(),
  /** The worker could not reach the store; the job retries (infrastructure Minors). */
  z.object({ outcome: z.literal('storage-error') }).strict(),
]);
export type UploadResultBody = z.infer<typeof uploadResultBody>;
