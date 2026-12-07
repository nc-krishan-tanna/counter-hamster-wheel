/**
 * Connection health (BR4.1 to BR4.3; reliability design NFR10.4): applied in the finish route's
 * transaction. A successful sync makes the connection `ok`; an access failure or an unavailable
 * kind fails it at once; three passing failures in a row fail it. Entering `failed` notifies every
 * active Admin once (`connection-failed`), leaving it notifies them once (`connection-recovered`);
 * U7's same-day rule stops repeats.
 */
import type { ConnectionHealth, FailureKind } from '@ce/db/schema';
import { sql } from 'kysely';
import type { OrgTransaction } from '../db/with-organisation.ts';
import type { Notify } from '../deps.ts';
import { activeAdminIds } from '../identity/index.ts';

/** BR4.1: passing failures in a row that fail a connection. */
export const FAILURES_TO_FAIL = 3;

export type RunResult =
  | { ok: true }
  | {
      ok: false;
      failureKind: FailureKind;
      code: string;
      message: string;
      retryAfterSeconds?: number;
    };

export interface HealthChange {
  from: ConnectionHealth;
  to: ConnectionHealth;
}

/** BR3.1: the next scheduled check, honouring the provider's retry-after when rate-limited. */
export function nextCheckAt(now: Date, pushActive: boolean, retryAfterSeconds?: number): Date {
  const regular = now.getTime() + (pushActive ? 15 : 2) * 60_000;
  const retry = retryAfterSeconds ? now.getTime() + retryAfterSeconds * 1000 : 0;
  return new Date(Math.max(regular, retry));
}

export async function applyRunResult(
  trx: OrgTransaction,
  d: { notify: Notify; now: Date },
  connectionId: string,
  result: RunResult,
): Promise<HealthChange | undefined> {
  const before = await trx
    .selectFrom('connections')
    .select(['health', 'consecutive_failures', 'push_active'])
    .where('connection_id', '=', connectionId)
    .forUpdate()
    .executeTakeFirst();
  if (!before) return undefined;
  const from = before.health;
  let to: ConnectionHealth;
  if (result.ok) {
    to = 'ok';
    await trx
      .updateTable('connections')
      .set({
        health: 'ok',
        consecutive_failures: 0,
        last_sync_at: d.now,
        failure_kind: null,
        last_error_code: null,
        last_error_message: null,
        failed_since: null,
        next_check_at: nextCheckAt(d.now, before.push_active),
      })
      .where('connection_id', '=', connectionId)
      .execute();
  } else {
    const failures = before.consecutive_failures + 1;
    to = result.failureKind !== 'passing' || failures >= FAILURES_TO_FAIL ? 'failed' : 'retrying';
    await trx
      .updateTable('connections')
      .set({
        health: to,
        consecutive_failures: failures,
        failure_kind: result.failureKind,
        last_error_code: result.code.slice(0, 60),
        last_error_message: result.message.slice(0, 500),
        failed_since: to === 'failed' ? sql`coalesce(failed_since, ${d.now}::timestamptz)` : null,
        next_check_at: nextCheckAt(d.now, before.push_active, result.retryAfterSeconds),
      })
      .where('connection_id', '=', connectionId)
      .execute();
  }
  const kind =
    from !== 'failed' && to === 'failed'
      ? 'connection-failed'
      : from === 'failed' && to === 'ok'
        ? 'connection-recovered'
        : undefined;
  if (kind)
    for (const admin of await activeAdminIds(trx))
      await d.notify.notify(trx, admin, kind, `connection:${connectionId}`);
  return { from, to };
}
