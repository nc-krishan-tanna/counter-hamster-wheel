import { sql, type Kysely } from 'kysely';
import { ADMIN_ACTIONS } from './0007_settings.ts';
import { RISK_SETTINGS_ACTION } from './0016_risk_settings.ts';
import { NOTIFICATION_KINDS } from './0017_notifications_freshness.ts';

/** BR2.8 and the security design's raw-link record: U8's admin activity actions. */
export const INGESTION_ADMIN_ACTIONS = [
  'connection-create',
  'connection-change',
  'connection-remove',
  'source-raw-link',
] as const;
import { enableOrganisationPolicy } from './policy.ts';

/** U8 functional spec (U7 Notify changes): the kinds U8 adds to U7's notifications. */
export const INGESTION_NOTIFICATION_KINDS = [
  'connection-failed',
  'connection-recovered',
  'upload-unreadable',
] as const;

/** U8 entities.md: the subject types U8's notifications point at. */
export const INGESTION_SUBJECT_TYPES = ['connection', 'source-document'] as const;

/** SyncRun.trigger, also the run guard's `sync_trigger`. */
export const SYNC_TRIGGERS = [
  'scheduled',
  'push',
  'sync-now',
  'first-run',
  'continuation',
] as const;

/** SourceDocument.unreadableReason (BR5.3). */
export const UNREADABLE_REASONS = [
  'empty',
  'no-text',
  'password-protected',
  'damaged',
  'too-much-text',
  'unsupported-type',
] as const;

const list = (values: readonly string[]) => sql.join(values.map((v) => sql.lit(v)));

/**
 * U8 ingestion (entities.md; security design NFR14.1; scalability design, run guard; reliability
 * design, per-kind breaker): connector kinds and the breaker (install-wide, no row-level
 * security), and the five organisation tables under `organisation_only` with grants to ce_api only
 * (ce_worker gets none: the worker reaches these rows through api, BR7.4). Two system-role lookups
 * answer only what they must. The built-in `upload` kind gets one connection per organisation.
 */
export async function up(db: Kysely<unknown>) {
  await sql`
    CREATE TABLE connector_kinds (
      kind_id text PRIMARY KEY CHECK (kind_id ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$' AND length(kind_id) BETWEEN 3 AND 40),
      display_name text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 80),
      contract_version integer NOT NULL CHECK (contract_version >= 1),
      status text NOT NULL CHECK (status IN ('available', 'refused')),
      refused_reason text CHECK (length(refused_reason) <= 500),
      scope_kinds text[] NOT NULL DEFAULT '{}',
      credential_fields jsonb NOT NULL DEFAULT '[]',
      push_mode text NOT NULL CHECK (push_mode IN ('none', 'webhook', 'listen')),
      -- Plan Assumptions: kinds U8 handles itself (upload); no registry entry, never scheduled.
      built_in boolean NOT NULL DEFAULT false,
      registered_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE connector_kind_breakers (
      kind_id text PRIMARY KEY REFERENCES connector_kinds (kind_id),
      open_until timestamptz NOT NULL
    );

    CREATE TABLE connections (
      connection_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      organisation_id uuid NOT NULL REFERENCES organisations (organisation_id),
      kind_id text NOT NULL REFERENCES connector_kinds (kind_id),
      display_name text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 80),
      external_account_id text CHECK (length(external_account_id) <= 200),
      -- The sealed credentials (security design): the entity's credentialRef.
      sealed_credentials jsonb,
      scopes jsonb NOT NULL DEFAULT '[]'
        CHECK (jsonb_typeof(scopes) = 'array' AND jsonb_array_length(scopes) <= 500),
      state text NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'disabled', 'removed')),
      health text NOT NULL DEFAULT 'waiting-first-sync'
        CHECK (health IN ('waiting-first-sync', 'ok', 'retrying', 'failed')),
      failure_kind text CHECK (failure_kind IN ('access', 'passing', 'connector-unavailable')),
      last_error_code text CHECK (length(last_error_code) <= 60),
      last_error_message text CHECK (length(last_error_message) <= 500),
      consecutive_failures integer NOT NULL DEFAULT 0 CHECK (consecutive_failures >= 0),
      failed_since timestamptz,
      last_sync_at timestamptz,
      last_attempt_at timestamptz,
      next_check_at timestamptz,
      cursor text CHECK (length(cursor) <= 4000),
      push_active boolean NOT NULL DEFAULT false,
      -- The run guard (scalability design).
      sync_pending boolean NOT NULL DEFAULT false,
      sync_trigger text CHECK (sync_trigger IN (${list(SYNC_TRIGGERS)})),
      sync_running_until timestamptz,
      push_setup_pending boolean NOT NULL DEFAULT false,
      push_setup_requested_at timestamptz,
      -- text, like every user reference; null for the built-in upload connection.
      created_by text,
      created_at timestamptz NOT NULL DEFAULT now(),
      removed_at timestamptz
    );
    -- BR2.3: one live connection per provider account across the install.
    CREATE UNIQUE INDEX connections_account_idx ON connections (kind_id, external_account_id)
      WHERE state <> 'removed' AND external_account_id IS NOT NULL;
    -- Entities: exactly one upload connection per organisation.
    CREATE UNIQUE INDEX connections_one_upload_idx ON connections (organisation_id)
      WHERE kind_id = 'upload';
    -- Performance design: the scheduler's due query.
    CREATE INDEX connections_due_idx ON connections (organisation_id, next_check_at)
      WHERE state = 'active';

    CREATE TABLE push_subscriptions (
      connection_id uuid PRIMARY KEY REFERENCES connections (connection_id),
      organisation_id uuid NOT NULL REFERENCES organisations (organisation_id),
      -- Only the SHA-256 of the push token (security design, Push intake).
      token_hash text NOT NULL UNIQUE,
      provider_subscription_id text CHECK (length(provider_subscription_id) <= 400),
      sealed_secret jsonb,
      expires_at timestamptz,
      last_push_at timestamptz,
      -- NFR4.11: the one listener stretch of this connection, while in the future.
      listener_until timestamptz
    );

    CREATE TABLE source_documents (
      source_document_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      organisation_id uuid NOT NULL REFERENCES organisations (organisation_id),
      connection_id uuid NOT NULL REFERENCES connections (connection_id),
      external_id text NOT NULL CHECK (length(external_id) BETWEEN 1 AND 400),
      scope_id text CHECK (length(scope_id) <= 400),
      kind text NOT NULL CHECK (kind IN ('document', 'message', 'transcript', 'export')),
      title text NOT NULL CHECK (length(title) BETWEEN 1 AND 500),
      url text CHECK (length(url) <= 2000),
      author text CHECK (length(author) <= 200),
      source_timestamp timestamptz NOT NULL,
      status text NOT NULL DEFAULT 'active'
        CHECK (status IN ('processing', 'active', 'unreadable', 'deleted-at-source')),
      unreadable_reason text CHECK (unreadable_reason IN (${list(UNREADABLE_REASONS)})),
      deleted_at_source_at timestamptz,
      current_version integer CHECK (current_version >= 1),
      current_content_hash text,
      media_type text CHECK (length(media_type) <= 200),
      byte_size bigint CHECK (byte_size >= 0),
      uploaded_by text,
      upload_object_ref text,
      first_seen_at timestamptz NOT NULL DEFAULT now(),
      last_seen_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (connection_id, external_id)
    );

    CREATE TABLE source_document_versions (
      source_document_id uuid NOT NULL REFERENCES source_documents (source_document_id),
      organisation_id uuid NOT NULL REFERENCES organisations (organisation_id),
      version_number integer NOT NULL CHECK (version_number >= 1),
      content_hash text NOT NULL,
      text_ref text,
      text_expires_at timestamptz,
      raw_content_ref text,
      excerpt_index jsonb NOT NULL CHECK (jsonb_typeof(excerpt_index) = 'array'),
      text_length integer NOT NULL CHECK (text_length BETWEEN 1 AND 5000000),
      changed_at timestamptz NOT NULL,
      stored_at timestamptz NOT NULL DEFAULT now(),
      -- W12: U9 released the text (under discard it is then removed).
      released_at timestamptz,
      PRIMARY KEY (source_document_id, version_number),
      UNIQUE (source_document_id, content_hash)
    );
    CREATE INDEX source_document_versions_text_expiry_idx
      ON source_document_versions (text_expires_at) WHERE text_ref IS NOT NULL;

    CREATE TABLE sync_runs (
      sync_run_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      organisation_id uuid NOT NULL REFERENCES organisations (organisation_id),
      connection_id uuid NOT NULL REFERENCES connections (connection_id),
      trigger text NOT NULL CHECK (trigger IN (${list(SYNC_TRIGGERS)})),
      started_at timestamptz NOT NULL DEFAULT now(),
      finished_at timestamptz,
      outcome text CHECK (outcome IN ('ok', 'partial', 'failed')),
      documents_seen integer NOT NULL DEFAULT 0 CHECK (documents_seen >= 0),
      documents_changed integer NOT NULL DEFAULT 0 CHECK (documents_changed >= 0),
      documents_skipped integer NOT NULL DEFAULT 0 CHECK (documents_skipped >= 0),
      error_code text CHECK (length(error_code) <= 60)
    );
    -- The 30-day clean-up (entities: kept 30 days).
    CREATE INDEX sync_runs_started_idx ON sync_runs (organisation_id, started_at);
  `.execute(db);

  for (const table of [
    'connections',
    'push_subscriptions',
    'source_documents',
    'source_document_versions',
    'sync_runs',
  ])
    await enableOrganisationPolicy(db, table);

  await sql`
    GRANT SELECT, INSERT, UPDATE ON connections, source_documents, source_document_versions TO ce_api;
    GRANT SELECT, INSERT, UPDATE, DELETE ON push_subscriptions, sync_runs TO ce_api;
    GRANT SELECT, INSERT, UPDATE ON connector_kinds, connector_kind_breakers TO ce_api;
  `.execute(db);

  // Security design: lookups that need no organisation in advance and answer only what they must.
  await sql`
    CREATE FUNCTION ingestion_push_target(p_token_hash text)
    RETURNS TABLE (organisation_id uuid, connection_id uuid, kind_id text)
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
      SELECT p.organisation_id, p.connection_id, c.kind_id
        FROM public.push_subscriptions p
        JOIN public.connections c ON c.connection_id = p.connection_id
       WHERE p.token_hash = p_token_hash
    $$;
    REVOKE ALL ON FUNCTION ingestion_push_target(text) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION ingestion_push_target(text) TO ce_api;

    CREATE FUNCTION ingestion_account_taken(p_kind_id text, p_external_account_id text)
    RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
      SELECT EXISTS (
        SELECT 1 FROM public.connections c
         WHERE c.kind_id = p_kind_id AND c.external_account_id = p_external_account_id
           AND c.state <> 'removed')
    $$;
    REVOKE ALL ON FUNCTION ingestion_account_taken(text, text) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION ingestion_account_taken(text, text) TO ce_api;
  `.execute(db);

  // U7 Notify changes (functional spec): the three kinds and two subject types.
  const kinds = list([...NOTIFICATION_KINDS, ...INGESTION_NOTIFICATION_KINDS]);
  await sql`
    ALTER TABLE notifications DROP CONSTRAINT notifications_kind_check;
    ALTER TABLE notifications ADD CONSTRAINT notifications_kind_check CHECK (kind IN (${kinds}));
    ALTER TABLE notifications DROP CONSTRAINT notifications_subject_type_check;
    ALTER TABLE notifications ADD CONSTRAINT notifications_subject_type_check
      CHECK (subject_type IN ('item', 'support-session', ${list(INGESTION_SUBJECT_TYPES)}));
    ALTER TABLE notification_preferences DROP CONSTRAINT notification_preferences_kind_check;
    ALTER TABLE notification_preferences ADD CONSTRAINT notification_preferences_kind_check
      CHECK (kind IN (${kinds}));
  `.execute(db);

  const actions = list([...ADMIN_ACTIONS, RISK_SETTINGS_ACTION, ...INGESTION_ADMIN_ACTIONS]);
  await sql`
    ALTER TABLE admin_activity
      DROP CONSTRAINT admin_activity_action_check,
      ADD CONSTRAINT admin_activity_action_check CHECK (action IN (${actions}));
  `.execute(db);

  // Functional design (built-in upload connection): the kind, one connection per existing
  // organisation, and one with each new organisation in the same transaction. As U3's built-in
  // types, a trigger owned by ce_migrate writes past row-level security for any organisation.
  await sql`
    INSERT INTO connector_kinds
      (kind_id, display_name, contract_version, status, scope_kinds, credential_fields, push_mode, built_in)
    VALUES ('upload', 'Upload', 1, 'available', '{}', '[]', 'none', true);
    INSERT INTO connections (organisation_id, kind_id, display_name, health)
    SELECT organisation_id, 'upload', 'Upload', 'ok' FROM organisations;

    CREATE FUNCTION create_upload_connection() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
    BEGIN
      INSERT INTO public.connections (organisation_id, kind_id, display_name, health)
        VALUES (NEW.organisation_id, 'upload', 'Upload', 'ok');
      RETURN NEW;
    END $$;
    REVOKE ALL ON FUNCTION create_upload_connection() FROM PUBLIC;
    CREATE TRIGGER built_in_upload_connection AFTER INSERT ON organisations
      FOR EACH ROW EXECUTE FUNCTION create_upload_connection();
  `.execute(db);
}
