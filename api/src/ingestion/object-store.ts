/**
 * The one `ObjectStore` (NFR12.1, NFR12.4; reliability design NFR10.8; security design, Object
 * store): put, get, delete, delete-many, list by prefix and presigned GET over the S3 API with
 * `@aws-sdk/client-s3`, path-style, for Garage, Supabase Storage or any S3-compatible service.
 * Every call has a 30-second limit and 2 retries; a store that still fails is `storage-unavailable`.
 * Callers reach it only through `forOrganisation`, which refuses a key outside that organisation's
 * prefix before any call. Shared with the worker through `@ce/api/ingestion/object-store`.
 */
import type { Readable } from 'node:stream';
import {
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
  type S3ClientConfig,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

export interface ObjectStoreConfig {
  /** Where api and worker reach the store (`http://garage:3900` self-hosted). */
  endpoint: string;
  /** Where people's browsers reach it, for presigned links (`https://files.<address>`). */
  publicUrl: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}

export type StorageOperation = 'put' | 'get' | 'delete' | 'list' | 'presign';

/** The store could not be reached or refused the call (after its retries). Never names a key. */
export class StorageError extends Error {
  readonly code = 'storage-unavailable';
  readonly operation: StorageOperation;
  constructor(operation: StorageOperation) {
    super(`object store ${operation} failed`);
    this.name = 'StorageError';
    this.operation = operation;
  }
}

/** A key outside the caller's organisation, or the object is not there. */
export class ObjectKeyError extends Error {
  readonly code: 'key-outside-organisation' | 'not-found';
  constructor(code: ObjectKeyError['code']) {
    super(code === 'not-found' ? 'object not found' : 'object key outside the organisation');
    this.name = 'ObjectKeyError';
    this.code = code;
  }
}

/** Security design, Bucket: the only key shapes, all under the organisation id. */
export const objectKeys = {
  text: (org: string, sourceDocumentId: string, version: number) =>
    `${org}/docs/${sourceDocumentId}/${version}/text`,
  raw: (org: string, sourceDocumentId: string, version: number) =>
    `${org}/docs/${sourceDocumentId}/${version}/raw`,
  upload: (org: string, sourceDocumentId: string) => `${org}/uploads/${sourceDocumentId}`,
  // U13: under the organisation like every key (`forOrganisation` refuses any other shape).
  export: (org: string, exportImportId: string) => `${org}/exports/${exportImportId}.zip`,
};

export interface StoredObject {
  key: string;
  lastModified: Date;
}

export interface OrganisationStore {
  put(key: string, body: Buffer | string, o?: { contentType?: string }): Promise<void>;
  /** Streams the body in 5 MB parts (NFR4.5). */
  putStream(key: string, body: Readable, o?: { contentType?: string }): Promise<void>;
  get(key: string): Promise<Buffer>;
  getStream(key: string): Promise<Readable>;
  /** U13: exactly `length` bytes from `start`; a range not wholly inside the object throws. */
  getRange(key: string, start: number, length: number): Promise<Uint8Array>;
  /** A missing object counts as deleted. */
  delete(key: string): Promise<void>;
  /** Returns how many keys are now gone (missing ones included). */
  deleteMany(keys: readonly string[]): Promise<number>;
  /** Every object under `prefix` (default: the whole organisation). */
  list(prefix?: string): Promise<StoredObject[]>;
  /** A GET link on the public address, as an attachment, never cached (security design). */
  presignGet(
    key: string,
    o: { expiresInSeconds: number; filename?: string; signedAt?: Date },
  ): Promise<string>;
}

export interface ObjectStore {
  forOrganisation(organisationId: string): OrganisationStore;
}

const LIMITS = { requestTimeoutMs: 30_000, connectionTimeoutMs: 5_000, maxAttempts: 3 } as const;
const PART_SIZE = 5 * 1024 * 1024;
const DELETE_BATCH = 1000;

function client(config: ObjectStoreConfig, endpoint: string) {
  const options: S3ClientConfig = {
    endpoint,
    region: config.region,
    forcePathStyle: true,
    credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
    // 2 retries with jitter (the SDK's standard mode), each attempt within 30 seconds.
    maxAttempts: LIMITS.maxAttempts,
    retryMode: 'standard',
    requestHandler: {
      requestTimeout: LIMITS.requestTimeoutMs,
      connectionTimeout: LIMITS.connectionTimeoutMs,
    },
    // Checksums only where the S3 API requires them: Garage and Supabase Storage both accept these.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  };
  return new S3Client(options);
}

const isMissing = (error: unknown) => {
  const e = error as { name?: string; $metadata?: { httpStatusCode?: number } };
  return e.name === 'NoSuchKey' || e.name === 'NotFound' || e.$metadata?.httpStatusCode === 404;
};

/**
 * The same store, telling `onError` the operation of every call that ends in `StorageError`
 * (observability design: `ingestion_storage_errors_total{operation}` in each process).
 */
export function countingStore(
  store: ObjectStore,
  onError: (operation: StorageOperation) => void,
): ObjectStore {
  return {
    forOrganisation(organisationId) {
      const inner = store.forOrganisation(organisationId);
      const counted =
        <A extends unknown[], R>(fn: (...args: A) => Promise<R>) =>
        async (...args: A) => {
          try {
            return await fn(...args);
          } catch (error) {
            if (error instanceof StorageError) onError(error.operation);
            throw error;
          }
        };
      return {
        put: counted(inner.put),
        putStream: counted(inner.putStream),
        get: counted(inner.get),
        getStream: counted(inner.getStream),
        getRange: counted(inner.getRange),
        delete: counted(inner.delete),
        deleteMany: counted(inner.deleteMany),
        list: counted(inner.list),
        presignGet: counted(inner.presignGet),
      };
    },
  };
}

/** Under `<organisationId>/`, with no `.`, `..` or empty segments (a prefix may end in `/`). */
function insideOrganisation(organisationId: string, key: string) {
  const parts = key.split('/');
  return (
    key.startsWith(`${organisationId}/`) &&
    !parts.some((p, i) => p === '..' || p === '.' || (p === '' && i < parts.length - 1))
  );
}

export function createObjectStore(
  config: ObjectStoreConfig,
  o: { onError?: (operation: StorageOperation) => void } = {},
): ObjectStore {
  const s3 = client(config, config.endpoint);
  const publicS3 = client(config, config.publicUrl);
  const Bucket = config.bucket;

  async function call<T>(operation: StorageOperation, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      if (error instanceof ObjectKeyError) throw error;
      if (operation === 'get' && isMissing(error)) throw new ObjectKeyError('not-found');
      if (operation === 'delete' && isMissing(error)) return undefined as T;
      o.onError?.(operation);
      throw new StorageError(operation);
    }
  }

  return {
    forOrganisation(organisationId) {
      const check = (key: string) => {
        if (!insideOrganisation(organisationId, key))
          throw new ObjectKeyError('key-outside-organisation');
      };
      const checked =
        <A extends unknown[], R>(fn: (key: string, ...rest: A) => Promise<R>) =>
        async (key: string, ...rest: A) => {
          check(key);
          return fn(key, ...rest);
        };

      return {
        put: checked((Key, body: Buffer | string, p: { contentType?: string } = {}) =>
          call('put', async () => {
            await s3.send(
              new PutObjectCommand({ Bucket, Key, Body: body, ContentType: p.contentType }),
            );
          }),
        ),
        putStream: checked((Key, body: Readable, p: { contentType?: string } = {}) =>
          call('put', async () => {
            await new Upload({
              client: s3,
              params: { Bucket, Key, Body: body, ContentType: p.contentType },
              partSize: PART_SIZE,
              queueSize: 1,
              leavePartsOnError: false,
            }).done();
          }),
        ),
        get: checked((Key) =>
          call('get', async () => {
            const res = await s3.send(new GetObjectCommand({ Bucket, Key }));
            if (!res.Body) throw new Error('empty body');
            return Buffer.from(await res.Body.transformToByteArray());
          }),
        ),
        getStream: checked((Key) =>
          call('get', async () => {
            const res = await s3.send(new GetObjectCommand({ Bucket, Key }));
            return res.Body as Readable;
          }),
        ),
        getRange: checked(async (Key, start: number, length: number) => {
          if (
            !Number.isSafeInteger(start) ||
            !Number.isSafeInteger(length) ||
            start < 0 ||
            length < 1
          )
            throw new RangeError('bad range');
          const bytes = await call('get', async () => {
            const res = await s3.send(
              new GetObjectCommand({ Bucket, Key, Range: `bytes=${start}-${start + length - 1}` }),
            );
            if (!res.Body) throw new Error('empty body');
            return res.Body.transformToByteArray();
          });
          // S3 shortens a range that runs past the end; the caller clamps, so a short read is a bug.
          if (bytes.length !== length) throw new RangeError('range past the end of the object');
          return bytes;
        }),
        delete: checked((Key) =>
          call('delete', async () => {
            await s3.send(new DeleteObjectCommand({ Bucket, Key }));
          }),
        ),
        async deleteMany(keys) {
          keys.forEach(check);
          let gone = 0;
          for (let i = 0; i < keys.length; i += DELETE_BATCH) {
            const batch = keys.slice(i, i + DELETE_BATCH);
            await call('delete', async () => {
              const res = await s3.send(
                new DeleteObjectsCommand({
                  Bucket,
                  Delete: { Objects: batch.map((Key) => ({ Key })), Quiet: true },
                }),
              );
              // A missing key counts as deleted: S3 is silent about it, Garage lists NoSuchKey.
              if ((res.Errors ?? []).some((e) => e.Code !== 'NoSuchKey'))
                throw new Error('delete-many refused');
            });
            gone += batch.length;
          }
          return gone;
        },
        async list(prefix = `${organisationId}/`) {
          check(prefix);
          const out: StoredObject[] = [];
          let token: string | undefined;
          do {
            const res = await call('list', () =>
              s3.send(
                new ListObjectsV2Command({ Bucket, Prefix: prefix, ContinuationToken: token }),
              ),
            );
            for (const c of res.Contents ?? [])
              if (c.Key) out.push({ key: c.Key, lastModified: c.LastModified ?? new Date(0) });
            token = res.IsTruncated ? res.NextContinuationToken : undefined;
          } while (token);
          return out;
        },
        presignGet: checked(
          (Key, p: { expiresInSeconds: number; filename?: string; signedAt?: Date }) =>
            call('presign', () =>
              getSignedUrl(
                publicS3,
                new GetObjectCommand({
                  Bucket,
                  Key,
                  ResponseContentDisposition: p.filename
                    ? `attachment; filename="${p.filename.replace(/[^\w.-]/g, '_')}"`
                    : 'attachment',
                  ResponseCacheControl: 'no-store',
                }),
                {
                  expiresIn: p.expiresInSeconds,
                  ...(p.signedAt ? { signingDate: p.signedAt } : {}),
                },
              ),
            ),
        ),
      };
    },
  };
}
