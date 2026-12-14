import { sql, type Kysely } from 'kysely';
import { ADMIN_ACTIONS } from './0007_settings.ts';
import { RISK_SETTINGS_ACTION } from './0016_risk_settings.ts';
import { INGESTION_ADMIN_ACTIONS } from './0018_ingestion.ts';
import { enableOrganisationPolicy } from './policy.ts';

/** U19's Admin activity actions (Background jobs tab). */
export const WEB_ADMIN_ACTIONS = ['dead-letter.retried', 'dead-letter.discarded'] as const;

/**
 * U19 web change and admin (infrastructure specification, Database migration; NFR5.5, NFR10.6,
 * NFR14.1). Forward-only: only adds.
 * - `organisation_logos`: uploaded logos (CC7), one row per stored object, under row-level security.
 * - `organisations.setup_guide_completed_at` and `setup_guide_step` (CC8): the first-run guide,
 *   separate from `setup_completed_at` (0005), which still means "first Admin created".
 * - Backfill: every organisation that already has an Admin has finished the guide (AC6.7.3).
 * - Indexes for the directory's name-prefix search (CC5) and pending-invitation paging (CC12).
 * - `drafts.proposal_id` (CC13) and the two dead-letter actions of the Admin activity record
 *   (CC2, CC3): needed by those contract changes, beyond the infrastructure specification's list.
 */
export async function up(db: Kysely<unknown>) {
  await sql`
    CREATE TABLE organisation_logos (
      logo_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      organisation_id uuid NOT NULL REFERENCES organisations (organisation_id),
      object_key text NOT NULL CHECK (char_length(object_key) BETWEEN 1 AND 500),
      content_type text NOT NULL CHECK (content_type IN ('image/png', 'image/webp', 'image/svg+xml')),
      size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 524288),
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX organisation_logos_org_idx ON organisation_logos (organisation_id, created_at);
  `.execute(db);
  await enableOrganisationPolicy(db, 'organisation_logos');
  await sql`GRANT SELECT, INSERT, DELETE ON organisation_logos TO ce_api`.execute(db);

  await sql`
    ALTER TABLE organisations
      ADD COLUMN setup_guide_completed_at timestamptz,
      ADD COLUMN setup_guide_step smallint CHECK (setup_guide_step BETWEEN 1 AND 4);
    GRANT UPDATE (setup_guide_completed_at, setup_guide_step) ON organisations TO ce_api;
    UPDATE organisations o SET setup_guide_completed_at = now()
     WHERE EXISTS (
       SELECT 1 FROM "user" u WHERE u.organisation_id = o.organisation_id AND u.role = 'Admin'
     );
  `.execute(db);

  await sql`
    CREATE INDEX user_directory_name_idx ON "user" (organisation_id, lower(name) text_pattern_ops);
    CREATE INDEX groups_directory_name_idx ON groups (organisation_id, lower(name) text_pattern_ops);
    CREATE INDEX invitations_pending_page_idx ON invitations (organisation_id, created_at DESC, invitation_id)
      WHERE status = 'pending';
  `.execute(db);

  // CC13: a draft can revise one of its author's proposals (revise mode, WF4).
  await sql`
    ALTER TABLE drafts ADD COLUMN proposal_id uuid REFERENCES proposals (proposal_id);
  `.execute(db);

  // NFR9.1 (CC2, CC3): the Admin activity record keeps dead-letter retries and discards.
  const actions = [
    ...ADMIN_ACTIONS,
    RISK_SETTINGS_ACTION,
    ...INGESTION_ADMIN_ACTIONS,
    ...WEB_ADMIN_ACTIONS,
  ];
  await sql`
    ALTER TABLE admin_activity
      DROP CONSTRAINT admin_activity_action_check,
      ADD CONSTRAINT admin_activity_action_check
        CHECK (action IN (${sql.join(actions.map((a) => sql.lit(a)))}));
  `.execute(db);
}
