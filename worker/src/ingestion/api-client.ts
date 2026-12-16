/**
 * The worker's client for api's `/internal/ingestion/*` routes (BR7.4; C1 worker access rule):
 * JSON over HTTP to `API_INTERNAL_URL` with the worker's system credential and the job's
 * organisation in `X-Organisation-Id`. `node:http` rather than `fetch`, because the internal
 * routes answer only for the host `api` and `fetch` cannot set the Host header (tests reach the
 * api on 127.0.0.1). A suspended organisation is a skip, not an error (BR7.1).
 */
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type {
  ExportTaskAnswer,
  ScanResultBody,
  FinishAnswer,
  FinishBody,
  PageCheckAnswer,
  PageCheckBody,
  PageCommitBody,
  StartAnswer,
  SyncJobPayload,
} from '@ce/api/ingestion/wire';

export class ApiCallError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string) {
    super(`internal ingestion call failed: ${status} ${code}`);
    this.name = 'ApiCallError';
    this.status = status;
    this.code = code;
  }
}

const DEFAULT_TIMEOUT_MS = 30_000;

export interface InternalCallOptions {
  apiUrl: string;
  systemToken: string;
  /** Host header override; production uses the URL's own host (`api`). */
  host?: string;
  timeoutMs?: number;
}

/**
 * One JSON call to api's internal address as the worker, for the job's organisation. Shared with
 * U9's extraction client. `extraHeaders` carries only fixed values (a job id), never content.
 */
export function createInternalCall(o: InternalCallOptions) {
  return function call<T>(
    organisationId: string,
    method: 'POST' | 'PUT' | 'GET' | 'DELETE',
    path: string,
    body?: unknown,
    extraHeaders: Record<string, string> = {},
  ) {
    const url = new URL(path, o.apiUrl);
    const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body), 'utf8');
    const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
    return new Promise<T>((resolve, reject) => {
      const req = send(
        url,
        {
          method,
          headers: {
            authorization: `Bearer ${o.systemToken}`,
            'x-organisation-id': organisationId,
            ...(payload
              ? { 'content-type': 'application/json', 'content-length': String(payload.length) }
              : {}),
            ...(o.host ? { host: o.host } : {}),
            ...extraHeaders,
          },
          timeout: o.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('error', () => reject(new ApiCallError(0, 'api-unreachable')));
          res.on('end', () => {
            const status = res.statusCode ?? 0;
            const text = Buffer.concat(chunks).toString('utf8');
            let parsed: unknown;
            try {
              parsed = text ? JSON.parse(text) : undefined;
            } catch {
              parsed = undefined;
            }
            if (status >= 200 && status < 300) return resolve(parsed as T);
            const code = (parsed as { code?: unknown } | undefined)?.code;
            reject(new ApiCallError(status, typeof code === 'string' ? code : 'api-error'));
          });
        },
      );
      req.on('timeout', () => req.destroy(new ApiCallError(0, 'api-timeout')));
      req.on('error', (e) =>
        reject(e instanceof ApiCallError ? e : new ApiCallError(0, 'api-unreachable')),
      );
      req.end(payload);
    });
  };
}

export function createIngestionApiClient(o: InternalCallOptions) {
  const call = createInternalCall(o);

  return {
    async startRun(
      organisationId: string,
      connectionId: string,
      trigger: SyncJobPayload['trigger'] | 'export',
      /** U13: the import an `export` run is for. */
      exportImportId?: string,
    ): Promise<StartAnswer> {
      try {
        return await call<StartAnswer>(
          organisationId,
          'POST',
          `/internal/ingestion/connections/${connectionId}/sync-runs`,
          exportImportId ? { trigger, exportImportId } : { trigger },
        );
      } catch (error) {
        // BR7.1: a suspended or gone organisation syncs nothing; the job completes.
        if (error instanceof ApiCallError && error.code === 'organisation-suspended')
          return { action: 'skip', reason: 'suspended' };
        if (error instanceof ApiCallError && error.status === 404)
          return { action: 'skip', reason: 'removed' };
        throw error;
      }
    },
    pageCheck: (organisationId: string, syncRunId: string, body: PageCheckBody) =>
      call<PageCheckAnswer>(
        organisationId,
        'POST',
        `/internal/ingestion/sync-runs/${syncRunId}/page-check`,
        body,
      ),
    pageCommit: (organisationId: string, syncRunId: string, body: PageCommitBody) =>
      call<{ changed: number }>(
        organisationId,
        'POST',
        `/internal/ingestion/sync-runs/${syncRunId}/page-commit`,
        body,
      ),
    finish: (organisationId: string, syncRunId: string, body: FinishBody) =>
      call<FinishAnswer>(
        organisationId,
        'POST',
        `/internal/ingestion/sync-runs/${syncRunId}/finish`,
        body,
      ),
    // U13: the export jobs' routes.
    renewRun: (organisationId: string, syncRunId: string) =>
      call<{ renewed: boolean }>(
        organisationId,
        'POST',
        `/internal/ingestion/sync-runs/${syncRunId}/renew`,
      ),
    exportTask: (organisationId: string, exportImportId: string) =>
      call<ExportTaskAnswer>(
        organisationId,
        'GET',
        `/internal/ingestion/exports/${exportImportId}`,
      ),
    exportScanResult: (organisationId: string, exportImportId: string, body: ScanResultBody) =>
      call<{ moved: boolean }>(
        organisationId,
        'POST',
        `/internal/ingestion/exports/${exportImportId}/scan-result`,
        body,
      ),
    exportFail: (organisationId: string, exportImportId: string, reason: string) =>
      call<{ moved: boolean }>(
        organisationId,
        'POST',
        `/internal/ingestion/exports/${exportImportId}/fail`,
        { reason },
      ),
    /** Shared transport for the push, listener and upload routes added beside the sync ones. */
    call,
  };
}

export type IngestionApiClient = ReturnType<typeof createIngestionApiClient>;
