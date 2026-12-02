import { sql, type Kysely } from 'kysely';
import { ADMIN_ACTIONS } from './0007_settings.ts';
import { enableOrganisationPolicy } from './policy.ts';

/** U5: the Admin activity action recorded for each risk-settings save (NFR9.1). */
export const RISK_SETTINGS_ACTION = 'risk-settings.saved';

/**
 * U5 impact assessment (entities.md RiskSettings; BR3.2 to BR3.5; NFR14.1): one row per
 * organisation with the affected-item thresholds and the item types that raise the risk level.
 * No row means the defaults apply. Grants go to ce_api only; the worker gets none.
 */
export async function up(db: Kysely<unknown>) {
  await sql`
    CREATE TABLE risk_settings (
      organisation_id uuid PRIMARY KEY REFERENCES organisations (organisation_id),
      medium_affected_count integer NOT NULL DEFAULT 5 CHECK (medium_affected_count >= 1),
      high_affected_count integer NOT NULL DEFAULT 15,
      medium_types text[] NOT NULL DEFAULT '{business-rule-or-policy,decision,context}',
      high_contradiction_types text[] NOT NULL DEFAULT '{business-rule-or-policy,decision}',
      updated_by text,
      updated_at timestamptz,
      CHECK (high_affected_count > medium_affected_count),
      FOREIGN KEY (organisation_id, updated_by) REFERENCES "user" (organisation_id, id)
    );
  `.execute(db);

  await enableOrganisationPolicy(db, 'risk_settings');
  await sql`GRANT SELECT, INSERT, UPDATE ON risk_settings TO ce_api`.execute(db);

  // NFR9.1: each save is written to the Admin activity record under its own action.
  const actions = [...ADMIN_ACTIONS, RISK_SETTINGS_ACTION];
  await sql`
    ALTER TABLE admin_activity
      DROP CONSTRAINT admin_activity_action_check,
      ADD CONSTRAINT admin_activity_action_check
        CHECK (action IN (${sql.join(actions.map((a) => sql.lit(a)))}))
  `.execute(db);
}
