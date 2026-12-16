/**
 * U14 NFR5.7 and U15 BR2.2: answers and conversation messages share 60 a minute per organisation,
 * whether a person asks through the REST routes or an agent through MCP `ask`. Search is not
 * counted.
 */
import type { Principal } from '../access/principal.ts';
import { hitLimit, LIMITS } from '../access/rate-limits.ts';
import type { Db } from '../db/pool.ts';
import { ProblemError } from '../domain/errors.ts';

/** Counts one answer; over the limit throws `rate-limited` with `retryAfter` in seconds. */
export async function limitAnswer(db: Db, principal: Principal): Promise<void> {
  const hit = await hitLimit(db, LIMITS.askAnswer, principal.organisationId);
  if (hit.allowed) return;
  const refused = new ProblemError('rate-limited');
  refused.retryAfter = hit.retryAfterSeconds;
  throw refused;
}
