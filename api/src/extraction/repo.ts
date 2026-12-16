/**
 * U9 extraction store (entities.md; reliability design, Lease; scalability design SD2). Every
 * function runs inside the caller's organisation transaction, so row-level security keeps each
 * organisation's rows apart; database time (`now()`) is the only clock the lease uses.
 */
import { sql } from 'kysely';
import type {
  DeferReason,
  ExtractionQueue,
  ExtractionRunStatus,
  ExtractionTrigger,
  ProposalStatus,
  StatementConfidence,
  StatementMatch,
  StatementOutcome,
} from '@ce/db/schema';
import type { OrgTransaction } from '../db/with-organisation.ts';
import { ProblemError } from '../domain/errors.ts';

export const LEASE_SECONDS = 120;
export const NEARBY_LIMIT = 10;
export const DEFAULT_DAILY_CAP = 2000;
const WAITING_STATES = ['open', 'changes-requested', 'out-of-date'] as const;
const NEARBY_STATES: ProposalStatus[] = [...WAITING_STATES, 'rejected'];

export interface OpenRunInput {
  sourceDocumentId: string;
  contentHash: string;
  changedAt: Date;
  queue: ExtractionQueue;
  trigger: ExtractionTrigger | null;
  /** The job's creation time: a failed run restarts only for a job made after it ended (BR1.5). */
  jobCreatedAt: Date;
}

export interface OpenRunResult {
  runId: string;
  status: ExtractionRunStatus;
  batchesDone: number;
  attempts: number;
  /** A newer version of the document has been announced (BR1.4). */
  newer: boolean;
  created: boolean;
  reset: boolean;
}

export interface RunRow {
  runId: string;
  sourceDocumentId: string;
  contentHash: string;
  status: ExtractionRunStatus;
  queue: ExtractionQueue;
  trigger: ExtractionTrigger | null;
  changedAt: Date;
  queuedAt: Date;
  waitingSince: Date;
  attempts: number;
  batchesDone: number;
  everDeferred: boolean;
  resumeCount: number;
  heartbeatAt: Date | null;
  reservedBatch: number | null;
  reservedSize: number | null;
}

const runColumns = [
  'run_id as runId',
  'source_document_id as sourceDocumentId',
  'content_hash as contentHash',
  'status',
  'queue',
  'trigger',
  'changed_at as changedAt',
  'queued_at as queuedAt',
  'waiting_since as waitingSince',
  'attempts',
  'batches_done as batchesDone',
  'ever_deferred as everDeferred',
  'resume_count as resumeCount',
  'heartbeat_at as heartbeatAt',
  'reserved_batch as reservedBatch',
  'reserved_size as reservedSize',
] as const;

export function getRun(trx: OrgTransaction, runId: string): Promise<RunRow | undefined> {
  return trx
    .selectFrom('extraction_runs')
    .select(runColumns)
    .where('run_id', '=', runId)
    .executeTakeFirst();
}

/** The run, or `not-found` (an unknown id or another organisation's, NFR14.1). */
export async function requireRun(trx: OrgTransaction, runId: string): Promise<RunRow> {
  const run = await getRun(trx, runId);
  if (!run) throw new ProblemError('not-found');
  return run;
}

async function newestHash(trx: OrgTransaction, sourceDocumentId: string) {
  const row = await trx
    .selectFrom('extraction_documents')
    .select('newest_content_hash')
    .where('source_document_id', '=', sourceDocumentId)
    .executeTakeFirst();
  return row?.newest_content_hash;
}

/**
 * WF1 step 2 (BR1.1, BR1.4, BR1.5): records the announced version on the document, creates the
 * run as `waiting` (or finds it), supersedes older waiting runs, and restarts a failed run for a
 * job created after it ended. `undefined` when the document is not this organisation's.
 */
export async function openRun(
  trx: OrgTransaction,
  input: OpenRunInput,
): Promise<OpenRunResult | undefined> {
  const exists = await trx
    .selectFrom('source_documents')
    .select('source_document_id')
    .where('source_document_id', '=', input.sourceDocumentId)
    .executeTakeFirst();
  if (!exists) return undefined;
  const organisationId = sql<string>`current_setting('app.organisation_id')::uuid`;
  // The newest announced version wins: a later `changedAt` moves it, an earlier one never does.
  await trx
    .insertInto('extraction_documents')
    .values({
      organisation_id: organisationId,
      source_document_id: input.sourceDocumentId,
      newest_content_hash: input.contentHash,
      newest_changed_at: input.changedAt,
    })
    .onConflict((oc) =>
      oc
        .columns(['organisation_id', 'source_document_id'])
        .doUpdateSet({
          newest_content_hash: (eb) => eb.ref('excluded.newest_content_hash'),
          newest_changed_at: (eb) => eb.ref('excluded.newest_changed_at'),
        })
        .where('extraction_documents.newest_changed_at', '<', input.changedAt),
    )
    .execute();
  const inserted = await trx
    .insertInto('extraction_runs')
    .values({
      organisation_id: organisationId,
      source_document_id: input.sourceDocumentId,
      content_hash: input.contentHash,
      queue: input.queue,
      trigger: input.trigger,
      changed_at: input.changedAt,
      waiting_since: sql`now()`,
      queued_at: input.jobCreatedAt,
    })
    .onConflict((oc) =>
      oc.columns(['organisation_id', 'source_document_id', 'content_hash']).doNothing(),
    )
    .returning('run_id')
    .executeTakeFirst();
  const newest = await newestHash(trx, input.sourceDocumentId);
  if (newest === input.contentHash)
    await trx
      .updateTable('extraction_runs')
      .set({ status: 'superseded', finished_at: sql`now()` })
      .where('source_document_id', '=', input.sourceDocumentId)
      .where('content_hash', '<>', input.contentHash)
      .where('status', '=', 'waiting')
      .execute();
  let run = await trx
    .selectFrom('extraction_runs')
    .select([...runColumns, 'finished_at as finishedAt'])
    .where('source_document_id', '=', input.sourceDocumentId)
    .where('content_hash', '=', input.contentHash)
    .executeTakeFirstOrThrow();
  let reset = false;
  if (run.status === 'failed' && run.finishedAt && input.jobCreatedAt > run.finishedAt) {
    run = await trx
      .updateTable('extraction_runs')
      .set({
        status: 'waiting',
        attempts: 0,
        finished_at: null,
        waiting_since: sql`now()`,
        queued_at: input.jobCreatedAt,
      })
      .where('run_id', '=', run.runId)
      .returning([...runColumns, 'finished_at as finishedAt'])
      .executeTakeFirstOrThrow();
    reset = true;
  }
  return {
    runId: run.runId,
    status: run.status,
    batchesDone: run.batchesDone,
    attempts: run.attempts,
    newer: newest !== input.contentHash,
    created: inserted !== undefined,
    reset,
  };
}

export type ClaimResult =
  | { outcome: 'claimed'; batchesDone: number; attempts: number; newer: boolean; first: boolean }
  | { outcome: 'busy' };

/**
 * NFR10.2 `claim`: takes the document's lease when it is free, lapsed or already this run's, and
 * moves the run to `reading`. A lapsed holder goes back to `waiting` (or `superseded` when a newer
 * version has been announced since). `busy` while another run holds a live lease.
 */
export async function claim(trx: OrgTransaction, runId: string): Promise<ClaimResult> {
  const run = await requireRun(trx, runId);
  if (run.status !== 'waiting' && run.status !== 'reading')
    throw new ProblemError('extraction-conflict');
  const before = await trx
    .selectFrom('extraction_documents')
    .select(['locked_by_run_id as holder', 'newest_content_hash as newest'])
    .where('source_document_id', '=', run.sourceDocumentId)
    .forUpdate()
    .executeTakeFirst();
  if (!before) throw new ProblemError('extraction-conflict');
  const taken = await trx
    .updateTable('extraction_documents')
    .set({
      locked_by_run_id: runId,
      locked_until: sql`now() + make_interval(secs => ${LEASE_SECONDS})`,
    })
    .where('source_document_id', '=', run.sourceDocumentId)
    .where((eb) =>
      eb.or([
        eb('locked_by_run_id', 'is', null),
        eb('locked_until', '<', sql<Date>`now()`),
        eb('locked_by_run_id', '=', runId),
      ]),
    )
    .returning('newest_content_hash')
    .executeTakeFirst();
  if (!taken) return { outcome: 'busy' };
  if (before.holder && before.holder !== runId)
    await trx
      .updateTable('extraction_runs')
      .set({
        status: sql`CASE WHEN content_hash = ${before.newest} THEN 'waiting' ELSE 'superseded' END`,
        finished_at: sql`CASE WHEN content_hash = ${before.newest} THEN NULL ELSE now() END`,
      })
      .where('run_id', '=', before.holder)
      .where('status', '=', 'reading')
      .execute();
  await trx
    .updateTable('extraction_runs')
    .set({ status: 'reading', heartbeat_at: sql`now()` })
    .where('run_id', '=', runId)
    .execute();
  return {
    outcome: 'claimed',
    batchesDone: run.batchesDone,
    attempts: run.attempts,
    newer: taken.newest_content_hash !== run.contentHash,
    first: run.heartbeatAt === null,
  };
}

/** NFR10.2 `renew`: moves a live lease on; `false` when it lapsed or was taken. */
export async function renew(trx: OrgTransaction, runId: string): Promise<boolean> {
  const held = await trx
    .updateTable('extraction_documents')
    .set({ locked_until: sql`now() + make_interval(secs => ${LEASE_SECONDS})` })
    .where('locked_by_run_id', '=', runId)
    .where('locked_until', '>', sql<Date>`now()`)
    .returning('source_document_id')
    .executeTakeFirst();
  if (!held) return false;
  await trx
    .updateTable('extraction_runs')
    .set({ heartbeat_at: sql`now()` })
    .where('run_id', '=', runId)
    .execute();
  return true;
}

/** Every write of a reading run first renews its lease in the same transaction (NFR10.2). */
export async function assertLease(trx: OrgTransaction, runId: string) {
  if (!(await renew(trx, runId))) throw new ProblemError('lease-lost');
}

async function releaseLease(trx: OrgTransaction, runId: string) {
  await trx
    .updateTable('extraction_documents')
    .set({ locked_by_run_id: null, locked_until: null })
    .where('locked_by_run_id', '=', runId)
    .execute();
}

/** BR1.2: the passage hashes of a document already read. */
export async function readPassages(trx: OrgTransaction, sourceDocumentId: string) {
  const rows = await trx
    .selectFrom('read_passages')
    .select('passage_hash')
    .where('source_document_id', '=', sourceDocumentId)
    .orderBy('passage_hash')
    .execute();
  return rows.map((r) => r.passage_hash);
}

export interface StatementRecord {
  fingerprint: string;
  confidence: StatementConfidence;
  match: StatementMatch | null;
  targetItemId: string | null;
  outcome: StatementOutcome;
  proposalId: string | null;
  excerpt: string | null;
  passageStart: number;
  passageEnd: number;
}

export interface BatchRecord {
  batchIndex: number;
  passageHashes: string[];
  statements: StatementRecord[];
}

/**
 * WF1 step 7.4 (BR1.2, BR5.4): statements upserted on (run, fingerprint), passages marked read and
 * `batchesDone` moved, all in the caller's one transaction. A batch already recorded answers the
 * same (a retried call); one ahead of `batchesDone` is refused.
 */
export async function recordBatch(trx: OrgTransaction, runId: string, batch: BatchRecord) {
  const run = await requireRun(trx, runId);
  if (run.status !== 'reading') throw new ProblemError('extraction-conflict');
  await assertLease(trx, runId);
  if (batch.batchIndex < run.batchesDone) return { batchesDone: run.batchesDone };
  if (batch.batchIndex > run.batchesDone) throw new ProblemError('extraction-conflict');
  const organisationId = sql<string>`current_setting('app.organisation_id')::uuid`;
  let found = 0;
  if (batch.statements.length > 0) {
    const rows = await trx
      .insertInto('extraction_statements')
      .values(
        batch.statements.map((s) => ({
          organisation_id: organisationId,
          run_id: runId,
          fingerprint: s.fingerprint,
          confidence: s.confidence,
          match: s.match,
          target_item_id: s.targetItemId,
          outcome: s.outcome,
          proposal_id: s.proposalId,
          excerpt: s.excerpt,
          passage_start: s.passageStart,
          passage_end: s.passageEnd,
        })),
      )
      .onConflict((oc) => oc.columns(['organisation_id', 'run_id', 'fingerprint']).doNothing())
      .returning('statement_id')
      .execute();
    found = rows.length;
  }
  if (batch.passageHashes.length > 0)
    await trx
      .insertInto('read_passages')
      .values(
        [...new Set(batch.passageHashes)].map((h) => ({
          organisation_id: organisationId,
          source_document_id: run.sourceDocumentId,
          passage_hash: h,
        })),
      )
      .onConflict((oc) => oc.doNothing())
      .execute();
  const moved = await trx
    .updateTable('extraction_runs')
    .set((eb) => ({
      batches_done: eb('batches_done', '+', 1),
      passages_read: eb('passages_read', '+', batch.passageHashes.length),
      statements_found: eb('statements_found', '+', found),
      reserved_batch: null,
      reserved_size: null,
    }))
    .where('run_id', '=', runId)
    .returning('batches_done')
    .executeTakeFirstOrThrow();
  return { batchesDone: moved.batches_done };
}

/** A statement already recorded for this fingerprint (PD3 exact shortcut), newest first. */
export async function byFingerprint(trx: OrgTransaction, fingerprint: string) {
  return trx
    .selectFrom('extraction_statements as s')
    .leftJoin('proposals as p', 'p.proposal_id', 's.proposal_id')
    .select([
      's.outcome',
      's.proposal_id as proposalId',
      's.target_item_id as targetItemId',
      'p.status as proposalStatus',
      'p.item_id as proposalItemId',
    ])
    .where('s.fingerprint', '=', fingerprint)
    .where((eb) =>
      eb.or([eb('s.proposal_id', 'is not', null), eb('s.outcome', '=', 'sighted-item')]),
    )
    .orderBy('s.statement_id')
    .execute();
}

export interface NearbyProposal {
  proposalId: string;
  status: ProposalStatus;
  title: string | null;
  content: string | null;
  updatedAt: Date;
}

/** BR4.2: the 10 most recent extracted proposals for a target (`new` for creating an item). */
export async function nearby(
  trx: OrgTransaction,
  target: string | 'new',
): Promise<NearbyProposal[]> {
  let q = trx
    .selectFrom('proposals')
    .select([
      'proposal_id as proposalId',
      'status',
      sql<string | null>`changes->>'title'`.as('title'),
      sql<string | null>`changes->>'content'`.as('content'),
      'updated_at as updatedAt',
    ])
    .where('origin', '=', 'extraction')
    .where('status', 'in', NEARBY_STATES);
  q =
    target === 'new'
      ? q.where('kind', '=', 'create')
      : q.where('kind', '=', 'change').where('item_id', '=', target);
  return q.orderBy('updated_at', 'desc').orderBy('proposal_id').limit(NEARBY_LIMIT).execute();
}

export interface SightingInput {
  subjectKind: 'item' | 'proposal';
  subjectId: string;
  sourceDocumentId: string;
  statementId: string | null;
  excerpt: string | null;
  afterRejection: boolean;
}

/** BR7.1: distinct source documents seen on an item, stored for ranking. */
export async function recomputeStrength(trx: OrgTransaction, itemId: string) {
  const organisationId = sql<string>`current_setting('app.organisation_id')::uuid`;
  const row = await trx
    .insertInto('item_strength')
    .values({
      organisation_id: organisationId,
      item_id: itemId,
      places_seen: sql<number>`(SELECT count(*)::int FROM sightings WHERE subject_kind = 'item' AND subject_id = ${itemId})`,
    })
    .onConflict((oc) =>
      oc.columns(['organisation_id', 'item_id']).doUpdateSet({
        places_seen: (eb) => eb.ref('excluded.places_seen'),
      }),
    )
    .returning('places_seen')
    .executeTakeFirstOrThrow();
  return row.places_seen;
}

/**
 * BR5.1 to BR5.3, BR7.1: one sighting per source per subject (an upsert), with the item's
 * strength recomputed; for a proposal, the number of distinct after-rejection sources.
 */
export async function addSighting(trx: OrgTransaction, s: SightingInput) {
  const organisationId = sql<string>`current_setting('app.organisation_id')::uuid`;
  await trx
    .insertInto('sightings')
    .values({
      organisation_id: organisationId,
      subject_kind: s.subjectKind,
      subject_id: s.subjectId,
      source_document_id: s.sourceDocumentId,
      statement_id: s.statementId,
      excerpt: s.excerpt,
      after_rejection: s.afterRejection,
    })
    .onConflict((oc) =>
      oc
        .columns(['organisation_id', 'subject_kind', 'subject_id', 'source_document_id'])
        .doNothing(),
    )
    .execute();
  if (s.subjectKind === 'item') {
    await recomputeStrength(trx, s.subjectId);
    return { afterRejectionSources: 0 };
  }
  const row = await trx
    .selectFrom('sightings')
    .select(sql<number>`count(DISTINCT source_document_id)::int`.as('n'))
    .where('subject_kind', '=', 'proposal')
    .where('subject_id', '=', s.subjectId)
    .where('after_rejection', '=', true)
    .executeTakeFirstOrThrow();
  return { afterRejectionSources: row.n };
}

/** The sightings of one subject, oldest first, with each source's title and url. */
export function sightingsOf(
  trx: OrgTransaction,
  subjectKind: 'item' | 'proposal',
  subjectId: string,
) {
  return trx
    .selectFrom('sightings as s')
    .innerJoin('source_documents as d', 'd.source_document_id', 's.source_document_id')
    .select([
      's.source_document_id as sourceDocumentId',
      'd.title',
      'd.url',
      's.excerpt',
      's.seen_at as seenAt',
      's.after_rejection as afterRejection',
    ])
    .where('s.subject_kind', '=', subjectKind)
    .where('s.subject_id', '=', subjectId)
    .orderBy('s.seen_at')
    .orderBy('s.sighting_id')
    .execute();
}

/**
 * BR7.3: U8 removed a connection's content; its documents' sightings and read passages go, and
 * every item they supported is recomputed.
 */
export async function removeConnectionSightings(trx: OrgTransaction, connectionId: string) {
  const docs = trx
    .selectFrom('source_documents')
    .select('source_document_id')
    .where('connection_id', '=', connectionId);
  const gone = await trx
    .deleteFrom('sightings')
    .where('source_document_id', 'in', docs)
    .returning(['subject_kind', 'subject_id'])
    .execute();
  await trx.deleteFrom('read_passages').where('source_document_id', 'in', docs).execute();
  const items = new Set(gone.filter((g) => g.subject_kind === 'item').map((g) => g.subject_id));
  for (const item of items) await recomputeStrength(trx, item);
  return gone.length;
}

export interface ReserveInput {
  runId: string;
  batchIndex: number;
  size: number;
  cap: number;
  /** The UTC day, `YYYY-MM-DD`. */
  day: string;
}

/**
 * SD2: reserves up to `size` passages of today's allowance for (run, batch). A second call for
 * the same batch answers the first reservation; a batch is cut to what is left; 0 when nothing is.
 */
export async function reserve(trx: OrgTransaction, r: ReserveInput): Promise<number> {
  const run = await requireRun(trx, r.runId);
  if (run.reservedBatch === r.batchIndex && run.reservedSize !== null) return run.reservedSize;
  const organisationId = sql<string>`current_setting('app.organisation_id')::uuid`;
  await trx
    .insertInto('extraction_usage')
    .values({ organisation_id: organisationId, day: r.day, used: 0 })
    .onConflict((oc) => oc.columns(['organisation_id', 'day']).doNothing())
    .execute();
  // The row lock serialises concurrent reservations, so `used` never passes the cap.
  const row = await trx
    .selectFrom('extraction_usage')
    .select('used')
    .where('day', '=', r.day)
    .forUpdate()
    .executeTakeFirstOrThrow();
  const granted = Math.max(0, Math.min(r.size, r.cap - row.used));
  if (granted > 0)
    await trx
      .updateTable('extraction_usage')
      .set((eb) => ({ used: eb('used', '+', granted) }))
      .where('day', '=', r.day)
      .where(sql<boolean>`used + ${granted} <= ${r.cap}`)
      .execute();
  await trx
    .updateTable('extraction_runs')
    .set({
      reserved_batch: granted > 0 ? r.batchIndex : null,
      reserved_size: granted > 0 ? granted : null,
    })
    .where('run_id', '=', r.runId)
    .execute();
  return granted;
}

/** SD2: a reservation that never reached the model goes back to today's allowance. */
export async function giveBack(trx: OrgTransaction, runId: string, day: string) {
  const run = await requireRun(trx, runId);
  if (!run.reservedSize) return;
  await trx
    .updateTable('extraction_usage')
    .set({ used: sql<number>`GREATEST(0, used - ${run.reservedSize})` })
    .where('day', '=', day)
    .execute();
  await trx
    .updateTable('extraction_runs')
    .set({ reserved_batch: null, reserved_size: null })
    .where('run_id', '=', runId)
    .execute();
}

export type RunEnd = 'done' | 'gone' | 'superseded' | 'failed';

/**
 * WF1 steps 10 and 11: ends a run. `done`, `gone` and `failed` only from `reading` with the lease
 * held; `superseded` also from `waiting` (BR6.7). The lease is released.
 */
export async function finish(trx: OrgTransaction, runId: string, end: RunEnd): Promise<RunRow> {
  const run = await requireRun(trx, runId);
  const allowed = run.status === 'reading' || (end === 'superseded' && run.status === 'waiting');
  if (!allowed) throw new ProblemError('extraction-conflict');
  if (run.status === 'reading') await assertLease(trx, runId);
  await releaseLease(trx, runId);
  return trx
    .updateTable('extraction_runs')
    .set({ status: end, finished_at: sql`now()`, reserved_batch: null, reserved_size: null })
    .where('run_id', '=', runId)
    .returning(runColumns)
    .executeTakeFirstOrThrow();
}

export interface PauseInput {
  reason: DeferReason | 'invalid-output';
}

/**
 * WF3, WF4: a reading (or not yet claimed) run goes back to `waiting`. `invalid-output` uses an
 * attempt and the 3rd ends it `failed`; any other reason marks the run deferred (NFR1 split).
 */
export async function pause(trx: OrgTransaction, runId: string, p: PauseInput) {
  const run = await requireRun(trx, runId);
  if (run.status !== 'reading' && run.status !== 'waiting')
    throw new ProblemError('extraction-conflict');
  if (run.status === 'reading') {
    await assertLease(trx, runId);
    await releaseLease(trx, runId);
  }
  const invalid = p.reason === 'invalid-output';
  const attempts = invalid ? run.attempts + 1 : run.attempts;
  const failed = attempts >= 3;
  const updated = await trx
    .updateTable('extraction_runs')
    .set({
      status: failed ? 'failed' : 'waiting',
      attempts,
      ...(failed ? { finished_at: sql`now()` } : {}),
      ...(invalid ? {} : { last_defer_reason: p.reason as DeferReason, ever_deferred: true }),
    })
    .where('run_id', '=', runId)
    .returning(runColumns)
    .executeTakeFirstOrThrow();
  return { run: updated, firstDeferral: !invalid && !run.everDeferred };
}

export async function getCap(trx: OrgTransaction) {
  const row = await trx
    .selectFrom('extraction_settings')
    .select([
      'daily_passage_cap as dailyPassageCap',
      'updated_by as updatedBy',
      'updated_at as updatedAt',
    ])
    .executeTakeFirst();
  return row ?? { dailyPassageCap: DEFAULT_DAILY_CAP, updatedBy: null, updatedAt: null };
}

export async function saveCap(trx: OrgTransaction, cap: number, userId: string) {
  const organisationId = sql<string>`current_setting('app.organisation_id')::uuid`;
  await trx
    .insertInto('extraction_settings')
    .values({
      organisation_id: organisationId,
      daily_passage_cap: cap,
      updated_by: userId,
      updated_at: sql`now()`,
    })
    .onConflict((oc) =>
      oc.column('organisation_id').doUpdateSet({
        daily_passage_cap: cap,
        updated_by: userId,
        updated_at: sql`now()`,
      }),
    )
    .execute();
}

/** NFR13.10: the Admin's extraction status (counts and times only). */
export async function status(trx: OrgTransaction, day: string) {
  const waiting = await trx
    .selectFrom('extraction_runs')
    .select([
      'last_defer_reason as reason',
      sql<number>`count(*)::int`.as('count'),
      sql<Date | null>`min(waiting_since)`.as('oldest'),
    ])
    .where('status', '=', 'waiting')
    .groupBy('last_defer_reason')
    .execute();
  const backfill = await trx
    .selectFrom('extraction_runs')
    .select(sql<number>`count(*)::int`.as('n'))
    .where('queue', '=', 'backfill')
    .where('status', 'in', ['waiting', 'reading'])
    .executeTakeFirstOrThrow();
  const usage = await trx
    .selectFrom('extraction_usage')
    .select('used')
    .where('day', '=', day)
    .executeTakeFirst();
  const oldest = waiting
    .map((w) => w.oldest)
    .filter((d): d is Date => d !== null)
    .sort((a, b) => a.getTime() - b.getTime())[0];
  return {
    waiting: waiting.map((w) => ({ reason: w.reason, count: w.count })),
    oldestWaitingSince: oldest ?? null,
    backfillLeft: backfill.n,
    passagesToday: usage?.used ?? 0,
  };
}
