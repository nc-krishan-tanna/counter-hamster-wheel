import { sql, type Kysely } from 'kysely';
import { NOTIFICATION_KINDS } from './0017_notifications_freshness.ts';
import { INGESTION_NOTIFICATION_KINDS } from './0018_ingestion.ts';
import { enableOrganisationPolicy } from './policy.ts';

/** NFR14.1: U9's eight tables, each under row-level security on the organisation. */
export const U9_ORGANISATION_TABLES = [
  'extraction_documents',
  'extraction_runs',
  'read_passages',
  'extraction_statements',
  'sightings',
  'item_strength',
  'extraction_usage',
  'extraction_settings',
] as const;

/** BR2.3: the Admins' notice that content has waited more than a day. */
export const EXTRACTION_NOTIFICATION_KINDS = ['extraction-waiting'] as const;

export const RUN_STATUSES = ['waiting', 'reading', 'done', 'gone', 'failed', 'superseded'] as const;
/** C3 `trigger`: U8's sync triggers, and `upload` for a person's upload. */
export const RUN_TRIGGERS = [
  'scheduled',
  'push',
  'sync-now',
  'first-run',
  'continuation',
  'export',
  'upload',
] as const;
export const DEFER_REASONS = [
  'not-configured',
  'timeout',
  'connection',
  'rate-limited',
  'provider-error',
  'busy',
  'cap',
  'lease',
] as const;
export const STATEMENT_OUTCOMES = [
  'proposed',
  'sighted-item',
  'sighted-open-proposal',
  'sighted-rejected-proposal',
  're-raised',
  'dropped-low-confidence',
  // BR6.1: U6 refused the proposal; the run records the problem on the statement.
  'failed',
] as const;

const list = (values: readonly string[]) => sql.join(values.map((v) => sql.lit(v)));

/**
 * U9 extraction (entities.md; scalability design SD2, SD4, SD7; reliability design, Lease;
 * observability design; NFR14.1). Forward-only: only adds.
 * - The eight extraction tables; a source document's rows go with it (BR7.3).
 * - `proposals.unsure` and `proposals.re_raised_from` (ExtractionMark); source excerpts live in
 *   the existing `sources` JSON.
 * - The `extraction-waiting` notification kind (BR2.3).
 * Grants go to ce_api only; the worker reaches these tables through api's internal routes.
 */
export async function up(db: Kysely<unknown>) {
  await sql`
    CREATE TABLE extraction_documents (
      organisation_id uuid NOT NULL REFERENCES organisations (organisation_id),
      source_document_id uuid NOT NULL
        REFERENCES source_documents (source_document_id) ON DELETE CASCADE,
      newest_content_hash text NOT NULL,
      newest_changed_at timestamptz NOT NULL,
      locked_by_run_id uuid,
      locked_until timestamptz,
      PRIMARY KEY (organisation_id, source_document_id)
    );
  `.execute(db);

  await sql`
    CREATE TABLE extraction_runs (
      run_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      organisation_id uuid NOT NULL REFERENCES organisations (organisation_id),
      source_document_id uuid NOT NULL
        REFERENCES source_documents (source_document_id) ON DELETE CASCADE,
      content_hash text NOT NULL,
      status text NOT NULL DEFAULT 'waiting' CHECK (status IN (${list(RUN_STATUSES)})),
      queue text NOT NULL CHECK (queue IN ('changed', 'backfill')),
      trigger text CHECK (trigger IN (${list(RUN_TRIGGERS)})),
      changed_at timestamptz NOT NULL,
      waiting_since timestamptz NOT NULL,
      queued_at timestamptz NOT NULL,
      last_defer_reason text CHECK (last_defer_reason IN (${list(DEFER_REASONS)})),
      ever_deferred boolean NOT NULL DEFAULT false,
      attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
      batches_done integer NOT NULL DEFAULT 0 CHECK (batches_done >= 0),
      passages_read integer NOT NULL DEFAULT 0 CHECK (passages_read >= 0),
      statements_found integer NOT NULL DEFAULT 0 CHECK (statements_found >= 0),
      reserved_batch integer CHECK (reserved_batch >= 0),
      reserved_size integer CHECK (reserved_size >= 0),
      heartbeat_at timestamptz,
      resume_count integer NOT NULL DEFAULT 0 CHECK (resume_count >= 0),
      finished_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (organisation_id, source_document_id, content_hash)
    );
    CREATE INDEX extraction_runs_sweep_idx
      ON extraction_runs (organisation_id, source_document_id, content_hash, status);
    CREATE INDEX extraction_runs_backlog_idx ON extraction_runs (status, heartbeat_at);
  `.execute(db);

  await sql`
    CREATE TABLE read_passages (
      organisation_id uuid NOT NULL REFERENCES organisations (organisation_id),
      source_document_id uuid NOT NULL
        REFERENCES source_documents (source_document_id) ON DELETE CASCADE,
      passage_hash text NOT NULL CHECK (char_length(passage_hash) BETWEEN 1 AND 128),
      first_read_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (organisation_id, source_document_id, passage_hash)
    );
  `.execute(db);

  await sql`
    CREATE TABLE extraction_statements (
      statement_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      organisation_id uuid NOT NULL REFERENCES organisations (organisation_id),
      run_id uuid NOT NULL REFERENCES extraction_runs (run_id) ON DELETE CASCADE,
      fingerprint text NOT NULL CHECK (char_length(fingerprint) BETWEEN 1 AND 64),
      confidence text NOT NULL CHECK (confidence IN ('high', 'medium', 'low')),
      match text CHECK (match IN ('already-says', 'changes-item', 'new-item')),
      target_item_id uuid REFERENCES items (item_id),
      outcome text NOT NULL CHECK (outcome IN (${list(STATEMENT_OUTCOMES)})),
      proposal_id uuid REFERENCES proposals (proposal_id),
      excerpt text CHECK (char_length(excerpt) <= 1000),
      passage_start integer NOT NULL CHECK (passage_start >= 0),
      passage_end integer NOT NULL CHECK (passage_end >= 0),
      UNIQUE (organisation_id, run_id, fingerprint)
    );
    CREATE INDEX extraction_statements_fingerprint_idx
      ON extraction_statements (organisation_id, fingerprint);
  `.execute(db);

  await sql`
    CREATE TABLE sightings (
      sighting_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      organisation_id uuid NOT NULL REFERENCES organisations (organisation_id),
      subject_kind text NOT NULL CHECK (subject_kind IN ('item', 'proposal')),
      subject_id uuid NOT NULL,
      source_document_id uuid NOT NULL
        REFERENCES source_documents (source_document_id) ON DELETE CASCADE,
      statement_id uuid REFERENCES extraction_statements (statement_id) ON DELETE SET NULL,
      excerpt text CHECK (char_length(excerpt) <= 1000),
      seen_at timestamptz NOT NULL DEFAULT now(),
      after_rejection boolean NOT NULL DEFAULT false,
      UNIQUE (organisation_id, subject_kind, subject_id, source_document_id)
    );
    CREATE INDEX sightings_source_idx ON sightings (organisation_id, source_document_id);
  `.execute(db);

  await sql`
    CREATE TABLE item_strength (
      organisation_id uuid NOT NULL REFERENCES organisations (organisation_id),
      item_id uuid NOT NULL REFERENCES items (item_id),
      places_seen integer NOT NULL DEFAULT 0 CHECK (places_seen >= 0),
      PRIMARY KEY (organisation_id, item_id)
    );
    CREATE TABLE extraction_usage (
      organisation_id uuid NOT NULL REFERENCES organisations (organisation_id),
      day date NOT NULL,
      used integer NOT NULL DEFAULT 0 CHECK (used >= 0),
      PRIMARY KEY (organisation_id, day)
    );
    CREATE TABLE extraction_settings (
      organisation_id uuid PRIMARY KEY REFERENCES organisations (organisation_id),
      daily_passage_cap integer NOT NULL DEFAULT 2000
        CHECK (daily_passage_cap BETWEEN 0 AND 100000),
      updated_by text,
      updated_at timestamptz
    );
  `.execute(db);

  await sql`
    ALTER TABLE proposals
      ADD COLUMN unsure boolean NOT NULL DEFAULT false,
      ADD COLUMN re_raised_from uuid REFERENCES proposals (proposal_id);
  `.execute(db);

  const kinds = list([
    ...NOTIFICATION_KINDS,
    ...INGESTION_NOTIFICATION_KINDS,
    ...EXTRACTION_NOTIFICATION_KINDS,
  ]);
  await sql`
    ALTER TABLE notifications DROP CONSTRAINT notifications_kind_check;
    ALTER TABLE notifications ADD CONSTRAINT notifications_kind_check CHECK (kind IN (${kinds}));
    ALTER TABLE notification_preferences DROP CONSTRAINT notification_preferences_kind_check;
    ALTER TABLE notification_preferences ADD CONSTRAINT notification_preferences_kind_check
      CHECK (kind IN (${kinds}));
  `.execute(db);

  for (const table of U9_ORGANISATION_TABLES) {
    await enableOrganisationPolicy(db, table);
    await sql`GRANT SELECT, INSERT, UPDATE, DELETE ON ${sql.table(table)} TO ce_api`.execute(db);
  }
}
