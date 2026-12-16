import { AsyncLocalStorage } from 'node:async_hooks';
import { sql, type Transaction } from 'kysely';
import type { Database } from '@ce/db/schema';
import type { Db } from './pool.ts';

export type OrgTransaction = Transaction<Database>;

/**
 * U15 (PD3): a per-statement deadline in milliseconds for every `withOrganisation` transaction
 * started inside `statementTimeoutMs.run(ms, ...)` (MCP tools). Postgres cancels a slower
 * statement with SQLSTATE 57014 and the transaction rolls back; nothing changes outside the scope.
 */
export const statementTimeoutMs = new AsyncLocalStorage<number>();

/**
 * Runs `fn` in one transaction with the organisation set (security design, "Every knowledge query
 * runs with the organisation set"). `set_config(..., true)` is the parameterised form of
 * `SET LOCAL`: the setting ends with the transaction, so a pooled connection never carries one
 * organisation into another request, and row-level security sees only this organisation's rows.
 * Route handlers and MCP tools get their database handle only from here (C7 lint rule).
 */
export function withOrganisation<T>(
  db: Db,
  organisationId: string,
  fn: (trx: OrgTransaction) => Promise<T>,
  options: { readOnly?: boolean } = {},
): Promise<T> {
  return db.transaction().execute(async (trx) => {
    // U2 support reads: must come before any other statement of the transaction.
    if (options.readOnly) await sql`SET TRANSACTION READ ONLY`.execute(trx);
    await sql`SELECT set_config('app.organisation_id', ${organisationId}::uuid::text, true)`.execute(
      trx,
    );
    const timeout = statementTimeoutMs.getStore();
    if (timeout !== undefined)
      await sql`SELECT set_config('statement_timeout', ${String(timeout)}, true)`.execute(trx);
    return fn(trx);
  });
}
