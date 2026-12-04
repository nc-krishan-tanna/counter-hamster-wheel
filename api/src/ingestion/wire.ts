/**
 * The `/internal/ingestion/*` bodies and answers (functional spec, Where each part runs): one zod
 * definition, checked by api's routes and typed for the worker's client
 * (`@ce/api/ingestion/wire`). Bodies are strict: an unknown field is refused. Nothing here carries
 * content except `excerptIndex` (offsets and hashes) and the metadata a document already has.
 */
import { z } from 'zod';

const uuid = z.uuid();
const key = z.string().min(1).max(600);
const code = z.string().regex(/^[a-z][a-z0-9-]{0,59}$/);

export const SYNC_TRIGGERS = [
  'scheduled',
  'push',
  'sync-now',
  'first-run',
  'continuation',
] as const;
export const syncJobPayload = z
  .object({ connectionId: uuid, trigger: z.enum(SYNC_TRIGGERS) })
  .strict();
export type SyncJobPayload = z.infer<typeof syncJobPayload>;

export const startBody = z.object({ trigger: z.enum(SYNC_TRIGGERS) }).strict();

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
  })
  .strict();
export type FinishBody = z.input<typeof finishBody>;

export type FinishAnswer = {
  outcome: 'ok' | 'partial' | 'failed';
  health: string;
};
