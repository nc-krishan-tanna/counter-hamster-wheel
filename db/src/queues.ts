import PgBoss from 'pg-boss';

/**
 * Production job types (reliability design, Jobs; contract C3). U2 publishes `email.send`
 * (consumed by its worker handler) and `user.deactivated` (consumed by U3 and U6); U7's api timer
 * publishes `freshness.daily-check`, consumed by its own runner in api. U8 adds the ingestion
 * types: the worker runs the `connection.*` and `upload.process` jobs, api the `source.*` ones.
 */
export const JOB_TYPES: readonly string[] = [
  'email.send',
  'user.deactivated',
  'freshness.daily-check',
  'connection.sync',
  'connection.push-setup',
  'connection.listen',
  'upload.process',
  'source.remove-content',
  'source.purge-raw',
  'source.retention',
  'source.orphan-cleanup',
  // C3: published by U8 for every new source document version, consumed by U9 (Extraction).
  'content.changed',
  // U13 (C3): an uploaded ChatGPT export's scan and import, run by the worker's export pool.
  'export.scan',
  'export.import',
  // U6 (C3): assesses a proposal revision and stores the result; run by an api runner.
  'proposal.reassess',
  // U14 (C3): one organisation's daily conversation expiry; published and run by api.
  'conversation.expire',
];

/** Queue defaults from the reliability design: 3 attempts in all, backoff, `<type>.dead`. */
export const QUEUE_DEFAULTS = { retryLimit: 2, retryBackoff: true } as const;

/**
 * U13 security design (Run lifecycle, Job expiry): an import expires after 2 h 30 min, above the
 * 2-hour stale limit, and is never retried (a retry would fail in the same place; BR5.7 as
 * revised); a scan expires after 30 minutes with the default retries.
 */
export const QUEUE_OPTIONS: Readonly<Record<string, Omit<PgBoss.Queue, 'name' | 'deadLetter'>>> = {
  'export.import': { expireInSeconds: 9_000, retryLimit: 0 },
  'export.scan': { expireInSeconds: 1_800, retryLimit: 2 },
  // U6 reliability design: one assessment is bounded by the AI gateway's own timeout.
  'proposal.reassess': { expireInSeconds: 300 },
  // U14 reliability design: batches of 200; a crash leaves the rest for the rerun.
  'conversation.expire': { expireInSeconds: 900 },
};

export const deadLetterQueue = (type: string) => `${type}.dead`;

/** Creates a job type's queue and its dead-letter queue unless they exist (idempotent). */
export async function ensureQueue(
  boss: PgBoss,
  type: string,
  options: Omit<PgBoss.Queue, 'name' | 'deadLetter'> = {},
) {
  const dead = deadLetterQueue(type);
  if (!(await boss.getQueue(dead))) await boss.createQueue(dead, { name: dead });
  if (!(await boss.getQueue(type))) {
    await boss.createQueue(type, { ...QUEUE_DEFAULTS, ...options, name: type, deadLetter: dead });
  }
}

/**
 * The only place pg-boss creates its schema and queues (`migrate: true`, as ce_migrate). The api
 * and worker start pg-boss with `migrate: false` and never create a queue (security design).
 */
export async function setupJobQueue(
  connectionString: string,
  types: readonly string[] = JOB_TYPES,
) {
  const boss = new PgBoss({
    connectionString,
    schema: 'pgboss',
    max: 1,
    migrate: true,
    supervise: false,
    schedule: false,
  });
  const errors: Error[] = [];
  boss.on('error', (error: Error) => errors.push(error));
  await boss.start();
  try {
    for (const type of types) await ensureQueue(boss, type, QUEUE_OPTIONS[type]);
  } finally {
    await boss.stop({ graceful: false, wait: true });
  }
  if (errors.length > 0) throw errors[0];
}
