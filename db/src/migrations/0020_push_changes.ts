import { sql, type Kysely } from 'kysely';
import { enableOrganisationPolicy } from './policy.ts';

/**
 * U12 BR5.7, NFR12.22 (security design, The U8 push changes): the per-connection store of
 * changes a push carried, waiting for the next sync run. One row per document (a later change
 * replaces the earlier one), ids only and never content, at most 1,000 per connection (kept by
 * the push intake). Removing a connection removes its rows. Row-level security and grants as for
 * push_subscriptions (NFR14.1, R-05).
 */
export async function up(db: Kysely<unknown>) {
  await sql`
    CREATE TABLE push_pending_changes (
      organisation_id uuid NOT NULL REFERENCES organisations (organisation_id),
      connection_id uuid NOT NULL REFERENCES connections (connection_id) ON DELETE CASCADE,
      external_id text NOT NULL CHECK (length(external_id) BETWEEN 1 AND 400),
      change_type text NOT NULL CHECK (change_type IN ('upsert', 'delete')),
      scope_id text CHECK (length(scope_id) <= 400),
      received_at timestamptz NOT NULL,
      PRIMARY KEY (connection_id, external_id)
    );
    -- The sync run's read and the intake's oldest-first cap, per connection.
    CREATE INDEX push_pending_changes_received_idx ON push_pending_changes (connection_id, received_at);
  `.execute(db);
  await enableOrganisationPolicy(db, 'push_pending_changes');
  await sql`GRANT SELECT, INSERT, UPDATE, DELETE ON push_pending_changes TO ce_api`.execute(db);
}
