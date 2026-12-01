import { sql, type Kysely } from 'kysely';

/**
 * Tenancy (entities `Organisation`, `OrganisationStatusChange`, `SupportSession`,
 * `SupportAccessEntry`): suspension (BR7.1, BR7.2), hosting region (BR6.10, NFR15.1), first-run
 * state (BR6.9), and the support log (BR7.4, BR7.5) with its page index (NFR2.3). Operator ids
 * reference `operator_user`, created in 0008, which adds those foreign keys.
 */
export async function up(db: Kysely<unknown>) {
  await sql`
    ALTER TABLE organisations
      DROP CONSTRAINT organisations_status_check,
      ADD CONSTRAINT organisations_status_check CHECK (status IN ('active', 'suspended')),
      ADD COLUMN suspended_reason text CHECK (char_length(suspended_reason) BETWEEN 1 AND 500),
      ADD COLUMN hosting_region text CHECK (char_length(hosting_region) BETWEEN 1 AND 64),
      ADD COLUMN setup_completed_at timestamptz;

    CREATE TABLE organisation_status_changes (
      status_change_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      organisation_id uuid NOT NULL REFERENCES organisations (organisation_id),
      operator_id text NOT NULL,
      from_status text NOT NULL CHECK (from_status IN ('active', 'suspended')),
      to_status text NOT NULL CHECK (to_status IN ('active', 'suspended')),
      reason text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 500),
      changed_at timestamptz NOT NULL DEFAULT now(),
      CHECK (from_status <> to_status)
    );
    CREATE INDEX organisation_status_changes_org_idx
      ON organisation_status_changes (organisation_id, changed_at DESC);

    CREATE TABLE support_sessions (
      support_session_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      organisation_id uuid NOT NULL REFERENCES organisations (organisation_id),
      operator_id text NOT NULL,
      reason text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 500),
      opened_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL,
      CHECK (expires_at > opened_at),
      UNIQUE (organisation_id, support_session_id)
    );

    CREATE TABLE support_access_entries (
      support_access_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      organisation_id uuid NOT NULL,
      support_session_id uuid NOT NULL,
      operator_id text NOT NULL,
      subject_ref text NOT NULL CHECK (char_length(subject_ref) BETWEEN 1 AND 300),
      reason text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 500),
      opened_at timestamptz NOT NULL DEFAULT now(),
      FOREIGN KEY (organisation_id, support_session_id)
        REFERENCES support_sessions (organisation_id, support_session_id)
    );
    CREATE INDEX support_access_entries_page_idx
      ON support_access_entries (organisation_id, opened_at DESC, support_access_id);
  `.execute(db);
}
