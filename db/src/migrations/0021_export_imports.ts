import { sql, type Kysely } from 'kysely';
import { SYNC_TRIGGERS } from './0018_ingestion.ts';
import { enableOrganisationPolicy } from './policy.ts';

/** U13 entities ExportImport.status. */
export const EXPORT_IMPORT_STATUSES = [
  'scanning',
  'choosing',
  'importing',
  'done',
  'refused',
  'failed',
] as const;

/** U13 BR6.4: the sync run an export import commits through. */
export const EXPORT_SYNC_TRIGGERS = [...SYNC_TRIGGERS, 'export'] as const;

/** BR5.1: the largest export accepted, 200 MB. */
export const MAX_EXPORT_BYTES = 209_715_200;

const list = (values: readonly string[]) => sql.join(values.map((v) => sql.lit(v)));

/**
 * U13 BR6.1, NFR12.27, NFR14.7 (security design, Run lifecycle and Isolation): one uploaded
 * ChatGPT export and what became of it. Row-level security and grants as for sync_runs; removing
 * a connection removes its imports; a removed sync run leaves the import without it.
 * `updated_at` times the stale and choosing windows from the last status change (plan
 * Assumptions). The `export` trigger joins the sync-run and run-guard checks.
 */
export async function up(db: Kysely<unknown>) {
  await sql`
    CREATE TABLE export_imports (
      id uuid PRIMARY KEY,
      organisation_id uuid NOT NULL REFERENCES organisations (organisation_id),
      connection_id uuid NOT NULL REFERENCES connections (connection_id) ON DELETE CASCADE,
      -- text, like every user reference (Better Auth ids are not uuids).
      uploaded_by text NOT NULL,
      object_key text CHECK (length(object_key) <= 600),
      size_bytes bigint NOT NULL CHECK (size_bytes BETWEEN 1 AND ${sql.lit(MAX_EXPORT_BYTES)}),
      status text NOT NULL DEFAULT 'scanning' CHECK (status IN (${list(EXPORT_IMPORT_STATUSES)})),
      projects_found jsonb,
      projects_chosen jsonb,
      counts jsonb,
      problems jsonb,
      sync_run_id uuid REFERENCES sync_runs (sync_run_id) ON DELETE SET NULL,
      refused_reason text CHECK (length(refused_reason) <= 500),
      created_at timestamptz NOT NULL DEFAULT now(),
      finished_at timestamptz,
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    -- BR5.1: the open-import counts per connection and per person.
    CREATE INDEX export_imports_connection_idx ON export_imports (connection_id, status);
    CREATE INDEX export_imports_uploader_idx ON export_imports (uploaded_by, status);

    ALTER TABLE sync_runs DROP CONSTRAINT sync_runs_trigger_check;
    ALTER TABLE sync_runs ADD CONSTRAINT sync_runs_trigger_check
      CHECK (trigger IN (${list(EXPORT_SYNC_TRIGGERS)}));
    ALTER TABLE connections DROP CONSTRAINT connections_sync_trigger_check;
    ALTER TABLE connections ADD CONSTRAINT connections_sync_trigger_check
      CHECK (sync_trigger IN (${list(EXPORT_SYNC_TRIGGERS)}));
  `.execute(db);
  await enableOrganisationPolicy(db, 'export_imports');
  await sql`GRANT SELECT, INSERT, UPDATE, DELETE ON export_imports TO ce_api`.execute(db);
}
