/**
 * The worker's job runner. The runner itself lives in `api` since U3 (api/src/jobs/runner.ts),
 * which runs the handlers that need the knowledge tables; the worker runs the rest.
 */
import type { JobHandler } from '@ce/api/jobs/runner';

export { createRunner, DeferError, type JobHandler } from '@ce/api/jobs/runner';

/** Production handlers by job type the worker runs. U1 ships none; later units add theirs. */
export const JOB_HANDLERS: Record<string, JobHandler> = {};
