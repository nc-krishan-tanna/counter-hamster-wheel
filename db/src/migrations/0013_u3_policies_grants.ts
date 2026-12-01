import { sql, type Kysely } from 'kysely';
import { enableOrganisationPolicy } from './policy.ts';

/** NFR14.1: U3's new tables, each under row-level security on the organisation. */
export const U3_ORGANISATION_TABLES = [
  'item_types',
  'link_types',
  'ownership_changes',
  'review_confirmations',
  'item_search',
] as const;

/** NFR9.1 (BR2.2): history nobody changes or deletes, whatever the grant. */
export const U3_INSERT_ONLY_TABLES = [
  'item_versions',
  'item_types',
  'link_types',
  'ownership_changes',
  'review_confirmations',
] as const;

/**
 * U3's row-level security (NFR14.1), grants (NFR9.1, NFR9.2), U2's insert-only trigger on the
 * history tables, and the links trigger: a link is never deleted and only its removal may change
 * (BR2.2, BR3.3); its removal time is stamped when only the removing version is given.
 */
export async function up(db: Kysely<unknown>) {
  for (const table of U3_ORGANISATION_TABLES) await enableOrganisationPolicy(db, table);

  // Trigger functions need no EXECUTE right to fire; only ce_api runs the search function.
  await sql`
    REVOKE ALL ON FUNCTION refuse_unknown_type(), fill_item_version(),
      item_search_document(text, text, text, jsonb) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION item_search_document(text, text, text, jsonb) TO ce_api;
    GRANT SELECT, INSERT ON item_types, link_types, ownership_changes, review_confirmations TO ce_api;
    GRANT SELECT, INSERT, UPDATE, DELETE ON item_search TO ce_api;
    GRANT UPDATE (status, last_reviewed_by) ON items TO ce_api;
    GRANT UPDATE (removed_at) ON links TO ce_api;
  `.execute(db);

  for (const table of U3_INSERT_ONLY_TABLES) {
    await sql`
      CREATE TRIGGER insert_only BEFORE UPDATE OR DELETE ON ${sql.table(table)}
        FOR EACH ROW EXECUTE FUNCTION refuse_insert_only_change();
      CREATE TRIGGER insert_only_truncate BEFORE TRUNCATE ON ${sql.table(table)}
        FOR EACH STATEMENT EXECUTE FUNCTION refuse_insert_only_change();
    `.execute(db);
  }

  await sql`
    CREATE FUNCTION guard_link_change() RETURNS trigger
    LANGUAGE plpgsql SET search_path = pg_catalog AS $$
    BEGIN
      IF current_user <> 'ce_migrate' THEN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'links are never deleted' USING ERRCODE = '42501';
        END IF;
        IF (NEW.link_id, NEW.organisation_id, NEW.from_item_id, NEW.to_item_id, NEW.link_type,
            NEW.added_in_version_id, NEW.added_at)
           IS DISTINCT FROM
           (OLD.link_id, OLD.organisation_id, OLD.from_item_id, OLD.to_item_id, OLD.link_type,
            OLD.added_in_version_id, OLD.added_at)
           OR OLD.removed_in_version_id IS NOT NULL THEN
          RAISE EXCEPTION 'links: only a live link''s removal may change' USING ERRCODE = '42501';
        END IF;
      END IF;
      IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
      IF NEW.removed_in_version_id IS NOT NULL AND NEW.removed_at IS NULL THEN
        NEW.removed_at := now();
      END IF;
      RETURN NEW;
    END $$;
    REVOKE ALL ON FUNCTION guard_link_change() FROM PUBLIC;
    CREATE TRIGGER guard_change BEFORE UPDATE OR DELETE ON links
      FOR EACH ROW EXECUTE FUNCTION guard_link_change();
  `.execute(db);
}
