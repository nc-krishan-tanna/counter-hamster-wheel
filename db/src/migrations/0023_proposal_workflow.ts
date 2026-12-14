import { sql, type Kysely } from 'kysely';
import { enableOrganisationPolicy } from './policy.ts';

/** NFR14.1: U6's eight new tables, each under row-level security on the organisation. */
export const U6_ORGANISATION_TABLES = [
  'approval_parties',
  'approvals',
  'change_requests',
  'supports',
  'reassessment_links',
  'drafts',
  'gap_requests',
  'support_settings',
] as const;

/** NFR9.1: history nobody changes or deletes through the product (security design, History and grants). */
export const U6_INSERT_ONLY_TABLES = [
  'approvals',
  'change_requests',
  'supports',
  'decisions',
] as const;

/**
 * U6 proposal workflow (entities.md; BR1.5, BR2.x, BR8.x; reliability design, Migration). Widens
 * the proposals and decisions checks, relaxes the owners check for a first version, adds the
 * tables and the indexes of the performance design. Parties of proposals still open are not
 * written here; the api works them out on first use. Existing rows take defaults (revision 1, no
 * capacity, not an override), so nothing that exists changes. Grants are at the end of this file.
 */
export async function up(db: Kysely<unknown>) {
  await sql`
    ALTER TABLE proposals
      DROP CONSTRAINT proposals_kind_check,
      DROP CONSTRAINT proposals_origin_check,
      DROP CONSTRAINT proposals_proposer_kind_check,
      DROP CONSTRAINT proposals_status_check,
      ADD CONSTRAINT proposals_kind_check
        CHECK (kind IN ('create', 'change', 'add-link', 'remove-link', 'reassess')),
      ADD CONSTRAINT proposals_origin_check
        CHECK (origin IN ('person', 'ai-agent', 'extraction', 'system')),
      ADD CONSTRAINT proposals_proposer_kind_check
        CHECK (proposer_kind IN ('user', 'service-account', 'system')),
      ADD CONSTRAINT proposals_status_check
        CHECK (status IN ('open', 'changes-requested', 'approved', 'rejected', 'withdrawn', 'out-of-date')),
      ADD COLUMN revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
      ADD COLUMN assessment jsonb,
      ADD COLUMN assessment_revision integer,
      ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();
    UPDATE proposals SET updated_at = created_at;

    ALTER TABLE decisions
      DROP CONSTRAINT decisions_outcome_check,
      ADD CONSTRAINT decisions_outcome_check CHECK (outcome IN ('approved', 'rejected', 'withdrawn')),
      ADD COLUMN capacity text CHECK (capacity IN ('owner', 'context-owner', 'approver', 'admin')),
      ADD COLUMN is_override boolean NOT NULL DEFAULT false,
      ADD COLUMN on_behalf_of jsonb;

    -- BR1.5: only a first version (an approved create) may have no owners.
    ALTER TABLE item_versions
      DROP CONSTRAINT item_versions_owners_check,
      ADD CONSTRAINT item_versions_owners_check
        CHECK (jsonb_typeof(owners) = 'array' AND (jsonb_array_length(owners) >= 1 OR version_number = 1));

    CREATE INDEX proposals_inbox_idx ON proposals (organisation_id, created_at DESC, proposal_id);
    CREATE INDEX proposals_status_idx ON proposals (organisation_id, status);
    CREATE INDEX proposals_proposer_idx ON proposals (organisation_id, proposer_id, status);

    CREATE TABLE approvals (
      approval_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      organisation_id uuid NOT NULL,
      proposal_id uuid NOT NULL,
      revision integer NOT NULL CHECK (revision >= 1),
      approver_id text NOT NULL,
      on_behalf_of jsonb,
      is_self_approval boolean NOT NULL DEFAULT false,
      is_override boolean NOT NULL DEFAULT false,
      override_reason text,
      comment text,
      satisfied jsonb NOT NULL DEFAULT '[]',
      approved_at timestamptz NOT NULL DEFAULT now(),
      CHECK (NOT is_override OR char_length(override_reason) >= 1),
      UNIQUE (organisation_id, approval_id),
      FOREIGN KEY (organisation_id, proposal_id) REFERENCES proposals (organisation_id, proposal_id),
      FOREIGN KEY (organisation_id, approver_id) REFERENCES "user" (organisation_id, id)
    );
    CREATE UNIQUE INDEX approvals_one_per_approver ON approvals (proposal_id, revision, approver_id, is_override);

    CREATE TABLE approval_parties (
      party_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      organisation_id uuid NOT NULL,
      proposal_id uuid NOT NULL,
      revision integer NOT NULL CHECK (revision >= 1),
      item_id uuid NOT NULL,
      owner_kind text NOT NULL CHECK (owner_kind IN ('user', 'group', 'context', 'pool')),
      owner_ref text,
      satisfied_by_approval_id uuid,
      -- Parties are derived and replaceable, so they go with their proposal (fixtures delete open ones).
      FOREIGN KEY (organisation_id, proposal_id) REFERENCES proposals (organisation_id, proposal_id) ON DELETE CASCADE,
      FOREIGN KEY (organisation_id, satisfied_by_approval_id) REFERENCES approvals (organisation_id, approval_id)
    );
    CREATE UNIQUE INDEX approval_parties_one_row
      ON approval_parties (proposal_id, revision, item_id, owner_kind, COALESCE(owner_ref, ''));
    CREATE INDEX approval_parties_proposal_idx ON approval_parties (organisation_id, proposal_id, revision);
    CREATE INDEX approval_parties_mine_idx ON approval_parties (organisation_id, owner_kind, owner_ref)
      WHERE satisfied_by_approval_id IS NULL;

    CREATE TABLE change_requests (
      change_request_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      organisation_id uuid NOT NULL,
      proposal_id uuid NOT NULL,
      revision integer NOT NULL CHECK (revision >= 1),
      requested_by text NOT NULL,
      reason text NOT NULL CHECK (char_length(reason) >= 1),
      requested_at timestamptz NOT NULL DEFAULT now(),
      FOREIGN KEY (organisation_id, proposal_id) REFERENCES proposals (organisation_id, proposal_id),
      FOREIGN KEY (organisation_id, requested_by) REFERENCES "user" (organisation_id, id)
    );
    CREATE INDEX change_requests_proposal_idx ON change_requests (proposal_id, revision);

    CREATE TABLE supports (
      support_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      organisation_id uuid NOT NULL,
      proposal_id uuid NOT NULL,
      user_id text NOT NULL,
      role_at_support text NOT NULL CHECK (role_at_support IN ('reader', 'contributor', 'approver', 'admin')),
      team_id uuid,
      comment text,
      supported_at timestamptz NOT NULL DEFAULT now(),
      FOREIGN KEY (organisation_id, proposal_id) REFERENCES proposals (organisation_id, proposal_id),
      FOREIGN KEY (organisation_id, user_id) REFERENCES "user" (organisation_id, id)
    );
    CREATE UNIQUE INDEX supports_one_per_person ON supports (proposal_id, user_id);

    CREATE TABLE reassessment_links (
      reassessment_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      organisation_id uuid NOT NULL,
      original_proposal_id uuid NOT NULL UNIQUE,
      context_item_id uuid NOT NULL,
      reassess_proposal_id uuid NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      FOREIGN KEY (organisation_id, original_proposal_id) REFERENCES proposals (organisation_id, proposal_id),
      FOREIGN KEY (organisation_id, reassess_proposal_id) REFERENCES proposals (organisation_id, proposal_id)
    );

    CREATE TABLE drafts (
      draft_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      organisation_id uuid NOT NULL REFERENCES organisations (organisation_id),
      user_id text NOT NULL,
      kind text NOT NULL CHECK (kind IN ('create', 'change', 'add-link', 'remove-link')),
      item_id uuid,
      changes jsonb NOT NULL,
      reason text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      FOREIGN KEY (organisation_id, user_id) REFERENCES "user" (organisation_id, id)
    );
    CREATE INDEX drafts_owner_idx ON drafts (organisation_id, user_id, updated_at);

    CREATE TABLE gap_requests (
      gap_request_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      organisation_id uuid NOT NULL REFERENCES organisations (organisation_id),
      raised_by text NOT NULL,
      question text NOT NULL CHECK (char_length(question) BETWEEN 1 AND 2000),
      nearest_context_id uuid,
      status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'accepted', 'dismissed')),
      draft_id uuid,
      resolution_reason text,
      resolved_by text,
      resolved_at timestamptz,
      idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 1 AND 200),
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (organisation_id, raised_by, idempotency_key)
    );
    CREATE INDEX gap_requests_status_idx ON gap_requests (organisation_id, status, created_at);

    CREATE TABLE support_settings (
      organisation_id uuid PRIMARY KEY REFERENCES organisations (organisation_id),
      supporter_count integer NOT NULL DEFAULT 5 CHECK (supporter_count >= 1),
      active_people_percent integer NOT NULL DEFAULT 10 CHECK (active_people_percent BETWEEN 1 AND 100),
      updated_by text,
      updated_at timestamptz
    );
  `.execute(db);

  for (const table of U6_ORGANISATION_TABLES) await enableOrganisationPolicy(db, table);

  // Grants live here, as in migrations 0013 and 0022: `applyGrants` also runs on databases that
  // are migrated only part of the way (the upgrade tests), where these tables do not exist.
  await sql`
    GRANT UPDATE (status, revision, changes, base_version_id, assessment, assessment_revision, updated_at)
      ON proposals TO ce_api;
    GRANT SELECT, INSERT ON approvals, change_requests, supports, reassessment_links TO ce_api;
    GRANT SELECT, INSERT, UPDATE (satisfied_by_approval_id), DELETE ON approval_parties TO ce_api;
    GRANT SELECT, INSERT, UPDATE, DELETE ON drafts TO ce_api;
    GRANT SELECT, INSERT, UPDATE (status, resolution_reason, resolved_by, resolved_at, draft_id)
      ON gap_requests TO ce_api;
    GRANT SELECT, INSERT, UPDATE ON support_settings TO ce_api;
  `.execute(db);

  for (const table of U6_INSERT_ONLY_TABLES) {
    await sql`
      CREATE TRIGGER insert_only BEFORE UPDATE OR DELETE ON ${sql.table(table)}
        FOR EACH ROW EXECUTE FUNCTION refuse_insert_only_change();
      CREATE TRIGGER insert_only_truncate BEFORE TRUNCATE ON ${sql.table(table)}
        FOR EACH STATEMENT EXECUTE FUNCTION refuse_insert_only_change();
    `.execute(db);
  }

  // No backfill of parties: `proposals/parties` (`ensureParties`) works them out in full (context
  // rule, both ends of a link) the first time a proposal is read or acted on.
}
