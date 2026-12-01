import { sql, type Kysely } from 'kysely';
import { enableOrganisationPolicy } from './policy.ts';

/** NFR14.1: U2's tables holding an organisation's data (security design, Accountability). */
export const U2_ORGANISATION_TABLES = [
  'invitations',
  'chat_workspace_links',
  'chat_identity_links',
  'organisation_settings',
  'admin_activity',
  'organisation_status_changes',
  'support_sessions',
  'support_access_entries',
] as const;

/** NFR9.1: records nobody changes or deletes through the product (BR5.6, BR7.6). */
export const INSERT_ONLY_TABLES = [
  'admin_activity',
  'organisation_status_changes',
  'support_access_entries',
] as const;

/**
 * U2's row-level security (NFR14.1), grants (NFR9.1), the insert-only trigger, and Tenancy's five
 * cross-organisation lookups (NFR14.2): `SECURITY DEFINER` functions owned by ce_migrate (which
 * owns the tables, so row-level security does not limit them), each returning a boolean or ids,
 * executable by ce_system only.
 */
export async function up(db: Kysely<unknown>) {
  for (const table of U2_ORGANISATION_TABLES) await enableOrganisationPolicy(db, table);

  await sql`
    GRANT SELECT, INSERT, UPDATE ON invitations TO ce_api;
    GRANT SELECT, INSERT ON chat_workspace_links TO ce_api;
    GRANT SELECT, INSERT, UPDATE, DELETE ON chat_identity_links TO ce_api;
    GRANT SELECT, INSERT, UPDATE ON organisation_settings TO ce_api;
    GRANT SELECT, INSERT ON admin_activity, organisation_status_changes, support_sessions,
      support_access_entries TO ce_api;
    GRANT SELECT, INSERT, UPDATE, DELETE ON rate_limit_counters TO ce_api;
    GRANT SELECT, INSERT, UPDATE, DELETE ON operator_user, operator_session, operator_account,
      operator_verification, operator_two_factor TO ce_api;
    GRANT INSERT ON organisations TO ce_api;
    GRANT UPDATE (status, suspended_reason, setup_completed_at) ON organisations TO ce_api;
    GRANT INSERT, DELETE ON groups, group_members TO ce_api;
    GRANT UPDATE (name, role) ON groups TO ce_api;
    GRANT INSERT ON service_accounts TO ce_api;
    GRANT UPDATE (status) ON service_accounts TO ce_api;
  `.execute(db);

  await sql`
    CREATE FUNCTION refuse_insert_only_change() RETURNS trigger
    LANGUAGE plpgsql SET search_path = pg_catalog AS $$
    BEGIN
      IF current_user <> 'ce_migrate' THEN
        RAISE EXCEPTION '% is insert-only', TG_TABLE_NAME USING ERRCODE = '42501';
      END IF;
      IF TG_LEVEL = 'STATEMENT' THEN RETURN NULL; END IF;
      RETURN COALESCE(NEW, OLD);
    END $$;
    REVOKE ALL ON FUNCTION refuse_insert_only_change() FROM PUBLIC;
  `.execute(db);
  for (const table of INSERT_ONLY_TABLES) {
    await sql`
      CREATE TRIGGER insert_only BEFORE UPDATE OR DELETE ON ${sql.table(table)}
        FOR EACH ROW EXECUTE FUNCTION refuse_insert_only_change();
      CREATE TRIGGER insert_only_truncate BEFORE TRUNCATE ON ${sql.table(table)}
        FOR EACH STATEMENT EXECUTE FUNCTION refuse_insert_only_change();
    `.execute(db);
  }

  await sql`
    CREATE FUNCTION email_in_use_elsewhere(p_email text, p_organisation_id uuid)
    RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
      SELECT EXISTS (
               SELECT 1 FROM public."user" u
                WHERE u.email = lower(p_email) AND u.organisation_id IS DISTINCT FROM p_organisation_id)
          OR EXISTS (
               SELECT 1 FROM public.invitations i
                WHERE i.email = lower(p_email) AND i.status = 'pending' AND i.expires_at > now()
                  AND i.organisation_id IS DISTINCT FROM p_organisation_id)
    $$;

    CREATE FUNCTION organisation_for_chat_workspace(p_platform text, p_external_workspace_id text)
    RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
      SELECT w.organisation_id FROM public.chat_workspace_links w
       WHERE w.platform = p_platform AND w.external_workspace_id = p_external_workspace_id
    $$;

    CREATE FUNCTION workspace_linked_elsewhere(
      p_platform text, p_external_workspace_id text, p_organisation_id uuid)
    RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
      SELECT EXISTS (
        SELECT 1 FROM public.chat_workspace_links w
         WHERE w.platform = p_platform AND w.external_workspace_id = p_external_workspace_id
           AND w.organisation_id <> p_organisation_id)
    $$;

    CREATE FUNCTION active_organisations()
    RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
      SELECT o.organisation_id FROM public.organisations o WHERE o.status = 'active' ORDER BY 1
    $$;

    CREATE FUNCTION support_session_check(p_support_session_id uuid, p_operator_id text)
    RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
      SELECT s.organisation_id FROM public.support_sessions s
       WHERE s.support_session_id = p_support_session_id AND s.operator_id = p_operator_id
         AND s.expires_at > now()
    $$;

    REVOKE ALL ON FUNCTION email_in_use_elsewhere(text, uuid),
      organisation_for_chat_workspace(text, text), workspace_linked_elsewhere(text, text, uuid),
      active_organisations(), support_session_check(uuid, text) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION email_in_use_elsewhere(text, uuid),
      organisation_for_chat_workspace(text, text), workspace_linked_elsewhere(text, text, uuid),
      active_organisations(), support_session_check(uuid, text) TO ce_system;
  `.execute(db);
}
