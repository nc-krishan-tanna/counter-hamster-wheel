/**
 * The C3 `JobQueue` interface over pg-boss 10 (reliability design, Jobs). Shared by `api`
 * (enqueue inside the request's transaction, dead letters) and `worker` (take, complete, fail,
 * defer). Every job carries its organisation; payloads hold ids only, never content (NFR6.1).
 */
import { CompiledQuery, sql } from 'kysely';
import PgBoss from 'pg-boss';
import { deadLetterQueue } from '@ce/db/queues';
import type { OrgTransaction } from '../db/with-organisation.ts';

export interface Job {
  /** Opaque: `<type>/<pg-boss id>`. */
  jobId: string;
  organisationId: string;
  type: string;
  /** The payload schema version of the job type (C3); 1 unless the publisher says otherwise. */
  version: number;
  payload: object;
  idempotencyKey?: string;
  /** 1 on the first run; at most `maxAttempts`. */
  attempts: number;
  /** 3 for every U1 queue (`retryLimit: 2`). */
  maxAttempts: number;
  createdAt: Date;
  runAfter: Date;
}

export interface JobError {
  code: string;
  message: string;
}

export interface DeadLetter {
  deadLetterId: string;
  job: Job;
  lastError: JobError | null;
  attempts: number;
  deadLetteredAt: Date;
}

export interface EnqueueOptions {
  /** Within one organisation and job type, a second enqueue with the same key returns the first job. */
  idempotencyKey?: string;
  runAfter?: Date;
  version?: number;
  /** U9 (PD1): pg-boss priority, higher first within the queue; 0 when not given. */
  priority?: number;
}

export interface DeadLetterPage {
  deadLetters: DeadLetter[];
  /** Pass back as `cursor` for the next page; null on the last page (C1 pagination). */
  nextCursor: string | null;
}

export interface JobQueue {
  /** Inserts on the caller's transaction, so a rolled-back change leaves no job; needs an organisation. */
  enqueue(
    trx: OrgTransaction,
    type: string,
    payload: object,
    options?: EnqueueOptions,
  ): Promise<string>;
  /** Lease-based (pg-boss `SKIP LOCKED`): safe with several worker copies. */
  take(types: readonly string[], batchSize: number): Promise<Job[]>;
  complete(jobId: string): Promise<void>;
  /**
   * Records a failed attempt. A retryable failure is retried with backoff and moves to `<type>.dead`
   * after the last attempt; a non-retryable one counts as the final attempt and goes there now (C3).
   */
  fail(jobId: string, error: JobError, retryable: boolean): Promise<void>;
  /** Re-schedules a taken job for `until` without using up an attempt (outages, C3 policy). */
  defer(jobId: string, until: Date, reason: string): Promise<void>;
  /** The current organisation's dead letters, oldest first, at most `limit` (default 50, max 200). */
  deadLetters(
    trx: OrgTransaction,
    options?: { type?: string; cursor?: string; limit?: number },
  ): Promise<DeadLetterPage>;
  retryDeadLetter(trx: OrgTransaction, deadLetterId: string): Promise<void>;
  discardDeadLetter(trx: OrgTransaction, deadLetterId: string, reason: string): Promise<void>;
}

interface StoredData {
  organisationId: string;
  version: number;
  payload: object;
  idempotencyKey?: string;
}

/** What `fail` stores as the job's output: code and message only, never content (NFR6.1). */
interface StoredOutput extends JobError {
  attempts: number;
  maxAttempts: number;
  /** The failed job's own times, kept for its dead letter (ISO 8601). */
  createdAt: string;
  runAfter: string;
}

/** Dead-letter cursor: the last row's `created_on` (as Postgres text, so no precision is lost) and id. */
function parseCursor(cursor: string): { at: string; id: string } {
  try {
    const value: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (
      Array.isArray(value) &&
      value.length === 2 &&
      typeof value[0] === 'string' &&
      !Number.isNaN(Date.parse(value[0])) &&
      typeof value[1] === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value[1])
    )
      return { at: value[0], id: value[1] };
  } catch {
    // Not base64url JSON: reported below.
  }
  throw new Error('invalid dead-letter cursor');
}

const SCHEMA = 'pgboss';
export const DEAD_LETTER_RETENTION_DAYS = 30;
const DEAD_LETTER_PAGE = { default: 50, max: 200 } as const;

/**
 * Starts pg-boss. `api` passes nothing: no maintenance. The worker passes `supervise: true` and is
 * the one process that runs pg-boss maintenance (expiry of abandoned jobs, archive, deletion; R-03):
 * its role's DML rights on the pgboss tables are all that needs. Never migrates or creates queues.
 */
export async function startBoss(
  connectionString: string,
  max = 5,
  maintenance: { supervise: boolean; maintenanceIntervalSeconds?: number } = { supervise: false },
): Promise<PgBoss> {
  const boss = new PgBoss({
    connectionString,
    schema: SCHEMA,
    max,
    migrate: false,
    supervise: maintenance.supervise,
    ...(maintenance.maintenanceIntervalSeconds
      ? { maintenanceIntervalSeconds: maintenance.maintenanceIntervalSeconds }
      : {}),
    schedule: false,
  });
  boss.on('error', (error: Error) =>
    console.error(JSON.stringify({ level: 'error', msg: 'job queue error', err: error.message })),
  );
  if (maintenance.supervise) {
    boss.on('maintenance', () => {
      applyDeadLetterRetention(boss).catch((error: Error) => boss.emit('error', error));
    });
  }
  await boss.start();
  return boss;
}

/**
 * C3 keeps a dead letter 30 days from when it was dead-lettered. pg-boss copies the failed job's
 * own `keep_until` instead, so the supervising worker resets it after each maintenance run; pg-boss
 * archives a `created` job once `keep_until` has passed and deletes the archive after 7 days.
 */
export async function applyDeadLetterRetention(boss: PgBoss) {
  await boss.getDb().executeSql(
    `UPDATE ${SCHEMA}.job SET keep_until = created_on + $1 * interval '1 day'
      WHERE name LIKE '%.dead' AND state = 'created'
        AND keep_until <> created_on + $1 * interval '1 day'`,
    [DEAD_LETTER_RETENTION_DAYS],
  );
}

function parseId(id: string): { name: string; id: string } {
  const at = id.lastIndexOf('/');
  if (at <= 0) throw new Error('job not found');
  return { name: id.slice(0, at), id: id.slice(at + 1) };
}

/** pg-boss runs its own SQL text on the caller's Kysely transaction (bound values, no string-built SQL). */
const onTransaction = (trx: OrgTransaction): PgBoss.Db => ({
  async executeSql(text, values) {
    const result = await trx.executeQuery(CompiledQuery.raw(text, values));
    return { rows: result.rows as unknown[] };
  },
});

async function currentOrganisationOf(trx: OrgTransaction): Promise<string> {
  const { rows } = await sql<{ org: string | null }>`
    SELECT NULLIF(current_setting('app.organisation_id', true), '') AS org
  `.execute(trx);
  const org = rows[0]?.org;
  if (!org) throw new Error('enqueue refused: no organisation set on the transaction');
  return org;
}

export function createJobQueue(boss: PgBoss): JobQueue {
  const db = boss.getDb();

  async function findDeadLetter(trx: OrgTransaction, deadLetterId: string) {
    const { name, id } = parseId(deadLetterId);
    const organisationId = await currentOrganisationOf(trx);
    const { rows } = await sql<{ data: StoredData }>`
      SELECT data FROM pgboss.job
       WHERE name = ${name} AND id = ${id}::uuid AND state = 'created' AND data->>'organisationId' = ${organisationId}
    `.execute(trx);
    if (!rows[0] || !name.endsWith('.dead')) throw new Error('dead letter not found');
    return { name, id, data: rows[0].data };
  }

  return {
    async enqueue(trx, type, payload, options = {}) {
      const organisationId = await currentOrganisationOf(trx);
      const key = options.idempotencyKey;
      if (key !== undefined) {
        // Serialise enqueues of one key, then answer a repeat with the first job (C3).
        // shortcut: a repeat is recognised while the first job is in pgboss.job (until pg-boss
        // archives it, 12 hours after it finishes); add an archive lookup if a publisher needs longer.
        await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${type}/${organisationId}/${key}`}, 0))`.execute(
          trx,
        );
        const { rows } = await sql<{ id: string }>`
          SELECT id FROM pgboss.job
           WHERE name = ${type} AND data->>'organisationId' = ${organisationId}
             AND data->>'idempotencyKey' = ${key}
           LIMIT 1
        `.execute(trx);
        if (rows[0]) return `${type}/${rows[0].id}`;
      }
      const data: StoredData = {
        organisationId,
        version: options.version ?? 1,
        payload,
        ...(key !== undefined ? { idempotencyKey: key } : {}),
      };
      const id = await boss.send(type, data, {
        db: onTransaction(trx),
        ...(options.runAfter ? { startAfter: options.runAfter } : {}),
        ...(options.priority !== undefined ? { priority: options.priority } : {}),
      });
      if (!id) throw new Error(`enqueue refused for job type ${type}`);
      return `${type}/${id}`;
    },

    async take(types, batchSize) {
      const jobs: Job[] = [];
      for (const type of types) {
        const fetched = await boss.fetch<StoredData>(type, { batchSize, includeMetadata: true });
        for (const job of fetched) {
          jobs.push({
            jobId: `${type}/${job.id}`,
            type,
            organisationId: job.data.organisationId,
            version: job.data.version,
            payload: job.data.payload,
            ...(job.data.idempotencyKey !== undefined
              ? { idempotencyKey: job.data.idempotencyKey }
              : {}),
            attempts: job.retryCount + 1,
            maxAttempts: job.retryLimit + 1,
            createdAt: job.createdOn,
            runAfter: job.startAfter,
          });
        }
      }
      return jobs;
    },

    async complete(jobId) {
      const { name, id } = parseId(jobId);
      await boss.complete(name, id);
    },

    async fail(jobId, error, retryable) {
      const { name, id } = parseId(jobId);
      const job = await boss.getJobById(name, id, { includeArchive: false });
      if (!job) throw new Error('job not found');
      const output: StoredOutput = {
        // Code and message only (C3 dead letters never hold content).
        code: error.code,
        message: error.message,
        attempts: job.retryCount + 1,
        maxAttempts: job.retryLimit + 1,
        createdAt: job.createdOn.toISOString(),
        runAfter: job.startAfter.toISOString(),
      };
      if (!retryable) {
        // The final attempt: no retries left, so pg-boss fails it to the dead-letter queue now.
        await db.executeSql(
          `UPDATE ${SCHEMA}.job SET retry_limit = retry_count
            WHERE name = $1 AND id = $2 AND state = 'active'`,
          [name, id],
        );
      }
      await boss.fail(name, id, output);
    },

    async defer(jobId, until, reason) {
      const { name, id } = parseId(jobId);
      // Back to `created` with no start time: the next fetch does not count a retry.
      await db.executeSql(
        `UPDATE ${SCHEMA}.job SET state = 'created', start_after = $3, started_on = NULL
          WHERE name = $1 AND id = $2 AND state = 'active'`,
        [name, id, until],
      );
      // The job id and reason only, never the payload (NFR6.1).
      console.log(JSON.stringify({ level: 'info', msg: 'job deferred', jobId, until, reason }));
    },

    async deadLetters(trx, options = {}) {
      const organisationId = await currentOrganisationOf(trx);
      const names = options.type ? [deadLetterQueue(options.type)] : null;
      const limit = Math.min(
        Math.max(options.limit ?? DEAD_LETTER_PAGE.default, 1),
        DEAD_LETTER_PAGE.max,
      );
      const after = options.cursor !== undefined ? parseCursor(options.cursor) : null;
      const { rows } = await sql<{
        name: string;
        id: string;
        data: StoredData;
        output: (Partial<StoredOutput> & { value?: { message?: string } }) | null;
        retry_limit: number;
        created_on: Date;
        created_text: string;
      }>`
        SELECT name, id, data, output, retry_limit, created_on, created_on::text AS created_text
          FROM pgboss.job
         WHERE state = 'created' AND name LIKE '%.dead'
           AND (${names}::text[] IS NULL OR name = ANY(${names}::text[]))
           AND data->>'organisationId' = ${organisationId}
           AND (${after?.at ?? null}::timestamptz IS NULL
                OR (created_on, id) > (${after?.at ?? null}::timestamptz, ${after?.id ?? null}::uuid))
         ORDER BY created_on, id
         LIMIT ${limit + 1}
      `.execute(trx);
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      const nextCursor =
        rows.length > limit && last
          ? Buffer.from(JSON.stringify([last.created_text, last.id])).toString('base64url')
          : null;
      const deadLetters = page.map((r) => {
        const type = r.name.slice(0, -'.dead'.length);
        // A job pg-boss expired on its last attempt has only a message: every attempt was used.
        const maxAttempts = r.output?.maxAttempts ?? r.retry_limit + 1;
        const attempts = r.output?.attempts ?? maxAttempts;
        const lastError = r.output?.code
          ? { code: r.output.code, message: r.output.message ?? '' }
          : r.output?.value?.message
            ? { code: 'expired', message: r.output.value.message }
            : null;
        return {
          deadLetterId: `${r.name}/${r.id}`,
          job: {
            jobId: `${r.name}/${r.id}`,
            type,
            organisationId,
            version: r.data.version ?? 1,
            payload: r.data.payload,
            ...(r.data.idempotencyKey !== undefined
              ? { idempotencyKey: r.data.idempotencyKey }
              : {}),
            attempts,
            maxAttempts,
            createdAt: r.output?.createdAt ? new Date(r.output.createdAt) : r.created_on,
            runAfter: r.output?.runAfter ? new Date(r.output.runAfter) : r.created_on,
          },
          lastError,
          attempts,
          deadLetteredAt: r.created_on,
        };
      });
      return { deadLetters, nextCursor };
    },

    async retryDeadLetter(trx, deadLetterId) {
      const dead = await findDeadLetter(trx, deadLetterId);
      await boss.send(dead.name.slice(0, -'.dead'.length), dead.data, { db: onTransaction(trx) });
      await boss.cancel(dead.name, dead.id, { db: onTransaction(trx) });
    },

    // shortcut: the reason (free text) is neither stored nor logged; C3's recorded admin action
    // arrives with the Admin dead-letter routes (U2/U8), which will write it to their audit record.
    async discardDeadLetter(trx, deadLetterId) {
      const dead = await findDeadLetter(trx, deadLetterId);
      await boss.cancel(dead.name, dead.id, { db: onTransaction(trx) });
    },
  };
}
