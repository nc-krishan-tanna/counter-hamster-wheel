import { sql, type Kysely } from 'kysely';

export const APPROVAL_RULES = [
  'item-owners-only',
  'item-or-context-owners',
  'context-owners-only',
] as const;

/**
 * Versions and links completed (entities ItemVersion, Link; BR1.2, BR6.2, BR6.6, BR7.1, BR8.4,
 * BR8.5). Existing versions get their proposer and reason from their proposal and the
 * organisation's default review period; existing links their times from their versions. A version
 * inserted without those (the previous image during a rollback) is filled the same way.
 */
export async function up(db: Kysely<unknown>) {
  await sql`
    ALTER TABLE item_versions
      ADD COLUMN type_version integer CHECK (type_version >= 1),
      ADD COLUMN type_fields jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(type_fields) = 'object'),
      ADD COLUMN applies_to jsonb CHECK (jsonb_typeof(applies_to) = 'object'),
      ADD COLUMN review_period_days integer CHECK (review_period_days BETWEEN 1 AND 3650),
      ADD COLUMN status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
      ADD COLUMN approval_rule text CHECK (approval_rule IN (${sql.join(APPROVAL_RULES.map((r) => sql.lit(r)))})),
      ADD COLUMN valid_until date,
      ADD COLUMN still_relevant_while text CHECK (char_length(still_relevant_while) BETWEEN 1 AND 2000),
      ADD COLUMN proposed_by text,
      ADD COLUMN reason text CHECK (char_length(reason) >= 1),
      DROP CONSTRAINT item_versions_flags_check,
      ADD CONSTRAINT item_versions_flags_check
        CHECK (flags <@ ARRAY['self-approved', 'admin-override']::text[]);

    UPDATE item_versions v
       SET type_version = 1,
           proposed_by = p.proposer_id,
           reason = p.reason,
           review_period_days = COALESCE(
             (SELECT s.default_review_period_days FROM organisation_settings s
               WHERE s.organisation_id = v.organisation_id), 90)
      FROM proposals p
     WHERE p.proposal_id = v.proposal_id;

    ALTER TABLE item_versions
      ALTER COLUMN type_version SET NOT NULL,
      ALTER COLUMN review_period_days SET NOT NULL,
      ALTER COLUMN proposed_by SET NOT NULL,
      ALTER COLUMN reason SET NOT NULL;

    CREATE FUNCTION fill_item_version() RETURNS trigger
    LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
    BEGIN
      IF NEW.proposed_by IS NULL OR NEW.reason IS NULL THEN
        SELECT COALESCE(NEW.proposed_by, p.proposer_id), COALESCE(NEW.reason, p.reason)
          INTO NEW.proposed_by, NEW.reason
          FROM public.proposals p
         WHERE p.organisation_id = NEW.organisation_id AND p.proposal_id = NEW.proposal_id;
      END IF;
      IF NEW.review_period_days IS NULL THEN
        NEW.review_period_days := COALESCE(
          (SELECT s.default_review_period_days FROM public.organisation_settings s
            WHERE s.organisation_id = NEW.organisation_id), 90);
      END IF;
      NEW.type_version := COALESCE(NEW.type_version, 1);
      RETURN NEW;
    END $$;
    CREATE TRIGGER fill_defaults BEFORE INSERT ON item_versions
      FOR EACH ROW EXECUTE FUNCTION fill_item_version();

    ALTER TABLE links ADD COLUMN added_at timestamptz, ADD COLUMN removed_at timestamptz;
    UPDATE links l SET added_at = v.approved_at
      FROM item_versions v WHERE v.version_id = l.added_in_version_id;
    UPDATE links l SET removed_at = v.approved_at
      FROM item_versions v WHERE v.version_id = l.removed_in_version_id;
    ALTER TABLE links
      ALTER COLUMN added_at SET NOT NULL,
      ALTER COLUMN added_at SET DEFAULT now(),
      ADD CONSTRAINT links_removed_together
        CHECK ((removed_in_version_id IS NULL) = (removed_at IS NULL));

    CREATE INDEX links_from_live_idx ON links (organisation_id, from_item_id)
      WHERE removed_in_version_id IS NULL;
    CREATE INDEX links_to_live_idx ON links (organisation_id, to_item_id)
      WHERE removed_in_version_id IS NULL;
    CREATE INDEX links_time_idx ON links (organisation_id, added_at);
    CREATE UNIQUE INDEX links_one_context ON links (organisation_id, from_item_id)
      WHERE link_type = 'in-context' AND removed_in_version_id IS NULL;
    CREATE INDEX item_versions_approved_idx ON item_versions (organisation_id, item_id, approved_at);
  `.execute(db);
}
