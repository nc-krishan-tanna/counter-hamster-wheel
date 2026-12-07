/**
 * The per-kind circuit breaker (reliability design Q3). Passing failures of one kind, across all
 * organisations, are counted in the shared `rate_limit_counters` (rule `connectorKindFailures`,
 * 300-second windows); the current and previous windows are added, so nothing older than ten
 * minutes counts and a burst across a boundary still trips it. At 20 the kind's breaker opens for
 * five minutes (an upsert that only moves `open_until` forward). While open, the scheduler and the
 * sync start skip the kind without counting; Sync now ignores it. Access failures never count.
 */
import { sql } from 'kysely';
import { hitLimit, LIMITS, previousWindowCount } from '../access/rate-limits.ts';
import type { Db } from '../db/pool.ts';

export const BREAKER_OPEN_MS = 5 * 60_000;
export const BREAKER_THRESHOLD = LIMITS.connectorKindFailures.max;

type Reader = Pick<Db, 'selectFrom'>;

export async function breakerOpen(db: Reader, kindId: string, now: Date): Promise<boolean> {
  const row = await db
    .selectFrom('connector_kind_breakers')
    .select('open_until')
    .where('kind_id', '=', kindId)
    .where('open_until', '>', now)
    .executeTakeFirst();
  return row !== undefined;
}

/** Counts one passing failure of the kind; true when this one opened (or re-opened) the breaker. */
export async function recordPassingFailure(db: Db, kindId: string, now: Date): Promise<boolean> {
  const rule = LIMITS.connectorKindFailures;
  const current = await hitLimit(db, rule, kindId, now);
  const previous = await previousWindowCount(db, rule, kindId, now);
  if (current.count + previous < BREAKER_THRESHOLD) return false;
  if (await breakerOpen(db, kindId, now)) return false;
  const until = new Date(now.getTime() + BREAKER_OPEN_MS);
  await sql`
    INSERT INTO connector_kind_breakers (kind_id, open_until) VALUES (${kindId}, ${until})
    ON CONFLICT (kind_id) DO UPDATE SET open_until = greatest(connector_kind_breakers.open_until, EXCLUDED.open_until)
  `.execute(db);
  return true;
}

/** Kinds whose breaker is open now (for the gauge). */
export async function openBreakers(db: Reader, now: Date): Promise<string[]> {
  const rows = await db
    .selectFrom('connector_kind_breakers')
    .select('kind_id')
    .where('open_until', '>', now)
    .execute();
  return rows.map((r) => r.kind_id);
}
