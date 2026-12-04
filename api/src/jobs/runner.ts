/**
 * The job runner behind the C3 `JobQueue`: takes jobs of the registered types and hands each
 * handler its job, including the job's organisation (reliability design, Jobs). Handlers must be
 * idempotent: a job can run more than once. U1 wrote it for the worker; U3 moved it here so `api`
 * runs the handlers that need the knowledge tables (`user.deactivated`, logical components), and
 * the worker re-exports it unchanged.
 */
import type { Job, JobQueue } from './job-queue.ts';

export type JobHandler = (job: Job) => Promise<void>;

/**
 * U8 (NFR design review follow-up, deferring a busy sync): a handler throws this when the job
 * cannot run yet. The runner re-schedules it for `until` with `queue.defer`, so no attempt is used
 * and the job is neither completed nor failed. The reason is a short code, never content.
 */
export class DeferError extends Error {
  readonly until: Date;
  readonly reason: string;
  constructor(until: Date, reason: string) {
    super(`job deferred: ${reason}`);
    this.name = 'DeferError';
    this.until = until;
    this.reason = reason;
  }
}

export interface RunnerMetrics {
  attempts: { inc(labels: { type: string; result: string }): void };
}

export function createRunner(options: {
  queue: JobQueue;
  handlers: Record<string, JobHandler>;
  metrics: RunnerMetrics;
  pollIntervalMs?: number;
  batchSize?: number;
}) {
  const types = Object.keys(options.handlers);
  const pollMs = options.pollIntervalMs ?? 1000;
  let running = false;
  let loop: Promise<void> | undefined;

  async function runOne(job: Job) {
    const handler = options.handlers[job.type];
    try {
      if (!handler) throw Object.assign(new Error('no handler'), { code: 'no-handler' });
      await handler(job);
      await options.queue.complete(job.jobId);
      options.metrics.attempts.inc({ type: job.type, result: 'completed' });
    } catch (error) {
      if (error instanceof DeferError) {
        await options.queue.defer(job.jobId, error.until, error.reason);
        options.metrics.attempts.inc({ type: job.type, result: 'deferred' });
        return;
      }
      const e = error as { code?: string; message?: string; retryable?: boolean };
      // Code and message only, never job content (C3 dead letters, NFR6.1). A handler marks a
      // failure `retryable: false` to dead-letter it at once (U2 email.send, provider 4xx).
      await options.queue.fail(
        job.jobId,
        { code: e.code ?? 'handler-failed', message: e.message ?? 'failed' },
        e.retryable !== false,
      );
      options.metrics.attempts.inc({ type: job.type, result: 'failed' });
    }
  }

  async function poll() {
    while (running) {
      let jobs: Job[] = [];
      try {
        jobs = types.length > 0 ? await options.queue.take(types, options.batchSize ?? 5) : [];
      } catch (error) {
        // A lost database is retried on the next poll; readiness reports it meanwhile.
        console.error(
          JSON.stringify({ level: 'error', msg: 'job take failed', err: (error as Error).message }),
        );
      }
      for (const job of jobs) await runOne(job);
      if (jobs.length === 0) await new Promise((r) => setTimeout(r, pollMs));
    }
  }

  return {
    start() {
      if (running) return;
      running = true;
      loop = poll();
    },
    /** Stops taking jobs and waits for the jobs in hand to finish. */
    async stop() {
      running = false;
      await loop;
    },
  };
}
