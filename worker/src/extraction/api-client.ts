/**
 * The worker's client for U9 (contract C1): api's `/internal/extraction/*` routes, U8's version and
 * release routes, and U3, U6 and U14's `/v1` routes on the internal address, where the worker's
 * system credential acts as the organisation's extraction service account (BR4.1, BR6.1).
 */
import type { ProposalChanges } from '@ce/db/schema';
import { createInternalCall, type InternalCallOptions } from '../ingestion/api-client.ts';

export type RunStatus = 'waiting' | 'reading' | 'done' | 'gone' | 'failed' | 'superseded';
export type Confidence = 'high' | 'medium' | 'low';
export type Match = 'already-says' | 'changes-item' | 'new-item';
export type Outcome =
  | 'proposed'
  | 'sighted-item'
  | 'sighted-open-proposal'
  | 'sighted-rejected-proposal'
  | 're-raised'
  | 'dropped-low-confidence'
  | 'failed';
export type PauseReason =
  | 'not-configured'
  | 'timeout'
  | 'connection'
  | 'rate-limited'
  | 'provider-error'
  | 'busy'
  | 'cap'
  | 'lease'
  | 'invalid-output';

export interface OpenRunBody {
  sourceDocumentId: string;
  contentHash: string;
  changedAt: string;
  queue: 'changed' | 'backfill';
  trigger: string | null;
  jobCreatedAt: string;
}

export interface OpenRunAnswer {
  runId: string;
  status: RunStatus;
  batchesDone: number;
  attempts: number;
  newer: boolean;
  created: boolean;
  reset: boolean;
  waitingSince: string;
  document: { title: string; url: string | null; ownerUserId: string | null };
}

export type ClaimAnswer =
  | { outcome: 'claimed'; batchesDone: number; attempts: number; newer: boolean; first: boolean }
  | { outcome: 'busy' };

export type VersionAnswer =
  | { gone: true }
  | {
      textKey: string;
      excerptIndex: { start: number; end: number; hash: string }[];
      title: string;
      url: string | null;
      author: string | null;
      changedAt: string;
    };

export interface StatementRecord {
  fingerprint: string;
  confidence: Confidence;
  match: Match | null;
  targetItemId: string | null;
  outcome: Outcome;
  proposalId: string | null;
  excerpt: string | null;
  passageStart: number;
  passageEnd: number;
}

export interface BatchBody {
  batchIndex: number;
  passageHashes: string[];
  statements: StatementRecord[];
}

export interface SightBody {
  subjectKind: 'item' | 'proposal';
  subjectId: string;
  excerpt: string | null;
}

export type SightAnswer =
  | {
      outcome: 'sighted-item' | 'sighted-open-proposal' | 'sighted-rejected-proposal';
      subjectId: string;
    }
  | { outcome: 'raise' }
  | {
      outcome: 're-raise';
      reRaisedFrom: string;
      kind: string;
      itemId: string;
      changes: Omit<ProposalChanges, 'sources'>;
      sources: { title: string; url?: string; excerpt?: string }[];
    };

export interface NearbyAnswer {
  exact: { kind: 'item'; itemId: string } | { kind: 'proposal'; proposalId: string } | null;
  proposals: {
    proposalId: string;
    status: string;
    title: string | null;
    content: string | null;
    updatedAt: string;
  }[];
}

export interface ProposeBody {
  kind: 'create' | 'change';
  itemId?: string;
  baseVersionId?: string;
  reason: string;
  changes: ProposalChanges;
  unsure?: boolean;
  reRaisedFrom?: string;
}

export interface ExtractionApi {
  openRun(org: string, body: OpenRunBody): Promise<OpenRunAnswer>;
  claim(org: string, runId: string): Promise<ClaimAnswer>;
  renew(org: string, runId: string): Promise<unknown>;
  version(org: string, sourceDocumentId: string, contentHash: string): Promise<VersionAnswer>;
  release(org: string, sourceDocumentId: string, contentHash: string): Promise<unknown>;
  readPassages(org: string, sourceDocumentId: string): Promise<{ passageHashes: string[] }>;
  reserve(
    org: string,
    runId: string,
    body: { batchIndex: number; size: number },
  ): Promise<{ granted: number; retryAt: string }>;
  pause(
    org: string,
    runId: string,
    body: { reason: PauseReason },
  ): Promise<{ status: RunStatus; attempts: number }>;
  recordBatch(org: string, runId: string, batch: BatchBody): Promise<{ batchesDone: number }>;
  sight(org: string, runId: string, body: SightBody): Promise<SightAnswer>;
  nearby(org: string, q: { target: string; fingerprint?: string }): Promise<NearbyAnswer>;
  finish(
    org: string,
    runId: string,
    body: { end: 'done' | 'gone' | 'superseded' },
  ): Promise<{ status: string }>;
  search(
    org: string,
    q: string,
    limit: number,
  ): Promise<{ results: { itemId: string; title: string; type: string }[] }>;
  item(
    org: string,
    itemId: string,
  ): Promise<{
    itemId: string;
    title: string;
    content: string;
    type: string;
    version: { versionId: string };
  }>;
  itemTypes(org: string): Promise<{ itemTypes: { typeKey: string }[] }>;
  propose(org: string, body: ProposeBody, idempotencyKey: string): Promise<{ proposalId: string }>;
}

export function createExtractionApiClient(o: InternalCallOptions): ExtractionApi {
  const call = createInternalCall(o);
  const runs = (runId: string, tail: string) => `/internal/extraction/runs/${runId}/${tail}`;
  return {
    openRun: (org, body) => call(org, 'POST', '/internal/extraction/runs', body),
    claim: (org, runId) => call(org, 'POST', runs(runId, 'claim'), {}),
    renew: (org, runId) => call(org, 'POST', runs(runId, 'renew'), {}),
    version: (org, doc, hash) =>
      call(org, 'GET', `/internal/ingestion/source-documents/${doc}/versions/${hash}`),
    release: (org, doc, hash) =>
      call(org, 'POST', `/internal/ingestion/source-documents/${doc}/versions/${hash}/release`, {}),
    readPassages: (org, doc) =>
      call(org, 'GET', `/internal/extraction/source-documents/${doc}/read-passages`),
    reserve: (org, runId, body) => call(org, 'POST', runs(runId, 'reservations'), body),
    pause: (org, runId, body) => call(org, 'POST', runs(runId, 'pause'), body),
    recordBatch: (org, runId, batch) => call(org, 'POST', runs(runId, 'batches'), batch),
    sight: (org, runId, body) =>
      call(org, 'POST', '/internal/extraction/sightings', { runId, ...body }),
    nearby: (org, q) => {
      const params = new URLSearchParams({ targetItemId: q.target });
      if (q.fingerprint) params.set('fingerprint', q.fingerprint);
      return call(org, 'GET', `/internal/extraction/proposals/nearby?${params.toString()}`);
    },
    finish: (org, runId, body) => call(org, 'POST', runs(runId, 'finish'), body),
    search: (org, q, limit) =>
      call(
        org,
        'GET',
        `/v1/query/search?${new URLSearchParams({ q, limit: String(limit) }).toString()}`,
      ),
    item: (org, itemId) => call(org, 'GET', `/v1/items/${itemId}`),
    itemTypes: (org) => call(org, 'GET', '/v1/item-types'),
    propose: (org, body, key) =>
      call(org, 'POST', '/v1/proposals', body, { 'idempotency-key': key }),
  };
}
