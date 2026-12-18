import { sql, type Kysely } from 'kysely';
import { ADMIN_ACTIONS } from './0007_settings.ts';
import { NOTIFICATION_KINDS } from './0017_notifications_freshness.ts';
import {
  INGESTION_ADMIN_ACTIONS,
  INGESTION_NOTIFICATION_KINDS,
  INGESTION_SUBJECT_TYPES,
} from './0018_ingestion.ts';
import { EXTRACTION_NOTIFICATION_KINDS } from './0026_extraction.ts';
import { RISK_SETTINGS_ACTION } from './0016_risk_settings.ts';
import { WEB_ADMIN_ACTIONS } from './0025_web_change_admin.ts';

/** BR5.3: the Admins' notice that the platform refused the bot's keys. */
export const CHAT_NOTIFICATION_KINDS = ['chat-app-failing'] as const;
export const CHAT_SUBJECT_TYPES = ['chat-workspace'] as const;
/** SD6: the Admin activity record for chat apps. */
export const CHAT_ADMIN_ACTIONS = [
  'chat-app.connected',
  'chat-app.keys-replaced',
  'chat-app.removed',
] as const;

const list = (values: readonly string[]) => sql.join(values.map((v) => sql.lit(v)));

/**
 * U16 chat assistant (entities.md; functional spec; security design SD4): additive only.
 * - `chat_workspace_links`: sealed bot keys, a display name and the keys' status.
 * - `chat_identity_links.dm_reference`: how to message a person directly later (BR1.5, BR5.7).
 * - `notification_preferences.chat` and `notifications.chat_delivered_at` (BR6).
 * - The `chat-app-failing` kind with subject type `chat-workspace`, and three Admin actions.
 * - `chat_links_for_address`: the one cross-organisation lookup the chatbot needs (BR5.2).
 */
export async function up(db: Kysely<unknown>) {
  await sql`
    ALTER TABLE chat_workspace_links
      ADD COLUMN sealed_credentials jsonb,
      ADD COLUMN display_name text CHECK (char_length(display_name) <= 200),
      ADD COLUMN status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'failing'));
    ALTER TABLE chat_identity_links ADD COLUMN dm_reference jsonb;
    ALTER TABLE notification_preferences ADD COLUMN chat boolean NOT NULL DEFAULT true;
    ALTER TABLE notifications ADD COLUMN chat_delivered_at timestamptz;
    GRANT UPDATE, DELETE ON chat_workspace_links TO ce_api;
  `.execute(db);

  const kinds = list([
    ...NOTIFICATION_KINDS,
    ...INGESTION_NOTIFICATION_KINDS,
    ...EXTRACTION_NOTIFICATION_KINDS,
    ...CHAT_NOTIFICATION_KINDS,
  ]);
  await sql`
    ALTER TABLE notifications DROP CONSTRAINT notifications_kind_check;
    ALTER TABLE notifications ADD CONSTRAINT notifications_kind_check CHECK (kind IN (${kinds}));
    ALTER TABLE notifications DROP CONSTRAINT notifications_subject_type_check;
    ALTER TABLE notifications ADD CONSTRAINT notifications_subject_type_check
      CHECK (subject_type IN ('item', 'support-session', ${list(INGESTION_SUBJECT_TYPES)}, ${list(CHAT_SUBJECT_TYPES)}));
    ALTER TABLE notification_preferences DROP CONSTRAINT notification_preferences_kind_check;
    ALTER TABLE notification_preferences ADD CONSTRAINT notification_preferences_kind_check
      CHECK (kind IN (${kinds}));
  `.execute(db);

  const actions = list([
    ...ADMIN_ACTIONS,
    RISK_SETTINGS_ACTION,
    ...INGESTION_ADMIN_ACTIONS,
    ...WEB_ADMIN_ACTIONS,
    ...CHAT_ADMIN_ACTIONS,
  ]);
  await sql`
    ALTER TABLE admin_activity
      DROP CONSTRAINT admin_activity_action_check,
      ADD CONSTRAINT admin_activity_action_check CHECK (action IN (${actions}));
  `.execute(db);

  // BR5.2: the organisation is known only from the address an event arrived on, so this lookup
  // runs before one is chosen. Definer function, executable by ce_system only.
  await sql`
    CREATE FUNCTION chat_links_for_address(p_address text, p_platform text)
    RETURNS TABLE (
      organisation_id uuid, status text, chat_workspace_link_id uuid,
      external_workspace_id text, sealed_credentials jsonb)
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
      SELECT o.organisation_id, o.status, w.chat_workspace_link_id, w.external_workspace_id,
             w.sealed_credentials
        FROM public.organisations o
        JOIN public.chat_workspace_links w ON w.organisation_id = o.organisation_id
       WHERE o.address = p_address AND w.platform = p_platform
         AND w.sealed_credentials IS NOT NULL
       ORDER BY w.linked_at
    $$;
    REVOKE ALL ON FUNCTION chat_links_for_address(text, text) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION chat_links_for_address(text, text) TO ce_system;
  `.execute(db);
}
