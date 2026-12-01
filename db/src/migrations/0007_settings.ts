import { sql, type Kysely } from 'kysely';

/** The 13 Admin actions of entities `AdminActivityEntry`. */
export const ADMIN_ACTIONS = [
  'invite',
  'invite-cancel',
  'role-change',
  'deactivate',
  'reactivate',
  'group-change',
  'service-account-create',
  'service-account-revoke',
  'workspace-link',
  'workspace-unlink',
  'settings-change',
  'personal-data-export',
  'personal-data-erase',
] as const;

/**
 * OrgSettings (entities `OrganisationSettings`, `AdminActivityEntry`; BR5.1 to BR5.6). Existing
 * organisations get the default settings (BR5.2). `updated_by` is empty until an Admin first
 * saves: settings are created with the organisation, before any person exists.
 */
export async function up(db: Kysely<unknown>) {
  await sql`
    CREATE TABLE organisation_settings (
      settings_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      organisation_id uuid NOT NULL UNIQUE REFERENCES organisations (organisation_id),
      privacy_preset text NOT NULL DEFAULT 'none' CHECK (privacy_preset IN ('none', 'gdpr', 'uk-gdpr')),
      security_classifications text[] NOT NULL DEFAULT '{}',
      sensitive_content_policy text NOT NULL DEFAULT 'keep-raw-admin-only'
        CHECK (sensitive_content_policy IN ('keep-raw-admin-only', 'discard-raw-keep-excerpt')),
      raw_content_retention_days integer CHECK (raw_content_retention_days >= 1),
      personal_data_requests boolean NOT NULL DEFAULT false,
      default_review_period_days integer NOT NULL DEFAULT 90
        CHECK (default_review_period_days BETWEEN 1 AND 3650),
      logo_ref text CHECK (char_length(logo_ref) BETWEEN 1 AND 500),
      primary_colour text CHECK (primary_colour ~ '^#[0-9a-f]{6}$'),
      updated_by text,
      updated_at timestamptz NOT NULL DEFAULT now(),
      FOREIGN KEY (organisation_id, updated_by) REFERENCES "user" (organisation_id, id)
    );

    CREATE TABLE admin_activity (
      entry_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      organisation_id uuid NOT NULL REFERENCES organisations (organisation_id),
      actor_id text NOT NULL,
      action text NOT NULL CHECK (action IN (${sql.join(ADMIN_ACTIONS.map((a) => sql.lit(a)))})),
      subject_ref text NOT NULL CHECK (char_length(subject_ref) BETWEEN 1 AND 200),
      changed_fields jsonb,
      occurred_at timestamptz NOT NULL DEFAULT now(),
      FOREIGN KEY (organisation_id, actor_id) REFERENCES "user" (organisation_id, id)
    );
    CREATE INDEX admin_activity_page_idx ON admin_activity (organisation_id, occurred_at DESC, entry_id);

    INSERT INTO organisation_settings (organisation_id) SELECT organisation_id FROM organisations;
  `.execute(db);
}
