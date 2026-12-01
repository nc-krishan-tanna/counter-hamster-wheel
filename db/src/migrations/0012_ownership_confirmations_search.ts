import { sql, type Kysely } from 'kysely';

/**
 * Ownership changes made by the system (entities OwnershipChange; BR5.2), "still correct"
 * confirmations (entities ReviewConfirmation; BR2.5), and the full-text search table (NFR Design
 * performance, NFR2.1): one row per unarchived item's current version, title weight A, why B,
 * content and text type fields C, English configuration, built here for existing items.
 */
export async function up(db: Kysely<unknown>) {
  await sql`
    CREATE TABLE ownership_changes (
      ownership_change_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      organisation_id uuid NOT NULL,
      item_id uuid NOT NULL,
      removed_owner text NOT NULL,
      reason text NOT NULL CHECK (reason IN ('owner-deactivated')),
      became_unowned boolean NOT NULL,
      occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      FOREIGN KEY (organisation_id, item_id) REFERENCES items (organisation_id, item_id),
      FOREIGN KEY (organisation_id, removed_owner) REFERENCES "user" (organisation_id, id)
    );
    CREATE INDEX ownership_changes_item_idx ON ownership_changes (organisation_id, item_id, occurred_at);

    CREATE TABLE review_confirmations (
      confirmation_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      organisation_id uuid NOT NULL,
      item_id uuid NOT NULL,
      version_id uuid NOT NULL,
      confirmed_by text NOT NULL,
      confirmed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      FOREIGN KEY (organisation_id, item_id) REFERENCES items (organisation_id, item_id),
      FOREIGN KEY (organisation_id, version_id) REFERENCES item_versions (organisation_id, version_id),
      FOREIGN KEY (organisation_id, confirmed_by) REFERENCES "user" (organisation_id, id)
    );
    CREATE INDEX review_confirmations_item_idx
      ON review_confirmations (organisation_id, item_id, confirmed_at);

    CREATE FUNCTION item_search_document(p_title text, p_why text, p_content text, p_type_fields jsonb)
    RETURNS tsvector LANGUAGE sql IMMUTABLE AS $$
      SELECT setweight(to_tsvector('english'::regconfig, coalesce(p_title, '')), 'A')
          || setweight(to_tsvector('english'::regconfig, coalesce(p_why, '')), 'B')
          || setweight(to_tsvector('english'::regconfig, coalesce(p_content, '') || ' ' || coalesce(
               (SELECT string_agg(f.value #>> '{}', ' ')
                  FROM jsonb_each(coalesce(p_type_fields, '{}'::jsonb)) AS f
                 WHERE jsonb_typeof(f.value) = 'string'), '')), 'C')
    $$;

    CREATE TABLE item_search (
      organisation_id uuid NOT NULL,
      item_id uuid NOT NULL,
      document tsvector NOT NULL,
      PRIMARY KEY (organisation_id, item_id),
      FOREIGN KEY (organisation_id, item_id) REFERENCES items (organisation_id, item_id)
    );
    CREATE INDEX item_search_document_idx ON item_search USING gin (document);

    INSERT INTO item_search (organisation_id, item_id, document)
      SELECT i.organisation_id, i.item_id, item_search_document(v.title, v.why, v.content, v.type_fields)
        FROM items i JOIN item_versions v ON v.version_id = i.current_version_id
       WHERE i.status = 'active';
  `.execute(db);
}
