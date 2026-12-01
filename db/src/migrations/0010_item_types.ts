import { sql, type Kysely } from 'kysely';

/** BR1.1: the eight built-in item types, keyed as U1 stored them, plus `context` (BR6.1). */
export const BUILT_IN_ITEM_TYPES: [string, string][] = [
  ['business-rule-or-policy', 'Business rule or policy'],
  ['process', 'Process'],
  ['glossary-term', 'Glossary term'],
  ['person', 'Person'],
  ['team', 'Team'],
  ['system', 'System'],
  ['decision', 'Decision'],
  ['context', 'Context'],
];

/** BR3.1: the built-in link types; U1's `applies-to` stays as a retired built-in type. */
export const BUILT_IN_LINK_TYPES: [string, string, 'active' | 'retired'][] = [
  ['governs', 'Governs', 'active'],
  ['part-of', 'Part of', 'active'],
  ['depends-on', 'Depends on', 'active'],
  ['owned-by', 'Owned by', 'active'],
  ['relates-to', 'Relates to', 'active'],
  ['supersedes', 'Supersedes', 'active'],
  ['in-context', 'In context', 'active'],
  ['applies-to', 'Applies to', 'retired'],
];

const values = (rows: string[][]) =>
  sql.join(rows.map((r) => sql`(${sql.join(r.map((v) => sql.lit(v)))})`));

/**
 * Item and link types (entities ItemType, LinkType; BR1.1 to BR1.3, BR3.1), versioned per
 * organisation. Every organisation, existing or created later, gets the built-in types. U1's
 * `items.type` column keeps its name and values (the previous image still runs for rollback,
 * infrastructure design) and now must name a type the organisation has; so must `links.link_type`.
 */
export async function up(db: Kysely<unknown>) {
  await sql`
    CREATE TABLE item_types (
      organisation_id uuid NOT NULL REFERENCES organisations (organisation_id),
      type_key text NOT NULL CHECK (type_key ~ '^[a-z][a-z0-9-]{1,39}$'),
      version integer NOT NULL CHECK (version >= 1),
      name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
      built_in boolean NOT NULL,
      fields jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(fields) = 'array'),
      status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired')),
      proposal_id uuid,
      approved_by text,
      approved_at timestamptz,
      PRIMARY KEY (organisation_id, type_key, version),
      CHECK (built_in = (proposal_id IS NULL)),
      FOREIGN KEY (organisation_id, approved_by) REFERENCES "user" (organisation_id, id)
    );

    CREATE TABLE link_types (
      organisation_id uuid NOT NULL REFERENCES organisations (organisation_id),
      link_type_key text NOT NULL CHECK (link_type_key ~ '^[a-z][a-z0-9-]{1,39}$'),
      version integer NOT NULL CHECK (version >= 1),
      name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
      built_in boolean NOT NULL,
      status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired')),
      proposal_id uuid,
      approved_by text,
      approved_at timestamptz,
      PRIMARY KEY (organisation_id, link_type_key, version),
      CHECK (built_in = (proposal_id IS NULL)),
      FOREIGN KEY (organisation_id, approved_by) REFERENCES "user" (organisation_id, id)
    );
  `.execute(db);

  // Owned by ce_migrate (the tables' owner), so it writes past row-level security for any
  // organisation, including one a product role is creating.
  await sql`
    CREATE FUNCTION seed_built_in_types() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
    BEGIN
      INSERT INTO public.item_types (organisation_id, type_key, version, name, built_in)
        SELECT NEW.organisation_id, k, 1, n, true FROM (VALUES ${values(BUILT_IN_ITEM_TYPES)}) AS b (k, n);
      INSERT INTO public.link_types (organisation_id, link_type_key, version, name, built_in, status)
        SELECT NEW.organisation_id, k, 1, n, true, s FROM (VALUES ${values(BUILT_IN_LINK_TYPES)}) AS b (k, n, s);
      RETURN NEW;
    END $$;
    REVOKE ALL ON FUNCTION seed_built_in_types() FROM PUBLIC;
    CREATE TRIGGER built_in_types AFTER INSERT ON organisations
      FOR EACH ROW EXECUTE FUNCTION seed_built_in_types();

    INSERT INTO item_types (organisation_id, type_key, version, name, built_in)
      SELECT o.organisation_id, k, 1, n, true
        FROM organisations o CROSS JOIN (VALUES ${values(BUILT_IN_ITEM_TYPES)}) AS b (k, n);
    INSERT INTO link_types (organisation_id, link_type_key, version, name, built_in, status)
      SELECT o.organisation_id, k, 1, n, true, s
        FROM organisations o CROSS JOIN (VALUES ${values(BUILT_IN_LINK_TYPES)}) AS b (k, n, s);
  `.execute(db);

  await sql`
    ALTER TABLE items
      DROP CONSTRAINT items_type_check,
      DROP CONSTRAINT items_status_check,
      ADD CONSTRAINT items_status_check CHECK (status IN ('active', 'archived')),
      ADD COLUMN last_reviewed_by text;
    UPDATE items i
       SET last_reviewed_by = v.approved_by,
           last_reviewed_at = COALESCE(i.last_reviewed_at, v.approved_at)
      FROM item_versions v
     WHERE v.version_id = i.current_version_id;
    ALTER TABLE links DROP CONSTRAINT links_link_type_check;

    CREATE FUNCTION refuse_unknown_type() RETURNS trigger
    LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
    BEGIN
      IF TG_TABLE_NAME = 'items' THEN
        IF NOT EXISTS (SELECT 1 FROM public.item_types t
                        WHERE t.organisation_id = NEW.organisation_id AND t.type_key = NEW.type) THEN
          RAISE EXCEPTION 'unknown item type' USING ERRCODE = '23514';
        END IF;
      ELSIF NOT EXISTS (SELECT 1 FROM public.link_types t
                         WHERE t.organisation_id = NEW.organisation_id AND t.link_type_key = NEW.link_type) THEN
        RAISE EXCEPTION 'unknown link type' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER known_type BEFORE INSERT OR UPDATE OF type ON items
      FOR EACH ROW EXECUTE FUNCTION refuse_unknown_type();
    CREATE TRIGGER known_type BEFORE INSERT OR UPDATE OF link_type ON links
      FOR EACH ROW EXECUTE FUNCTION refuse_unknown_type();
  `.execute(db);
}
