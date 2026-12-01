import { sql, type Kysely } from 'kysely';

const ROLES = sql`('Reader', 'Contributor', 'Approver', 'Admin')`;

/**
 * IdentityAccess (entities `User`, `Group`, `ServiceAccount`, `Invitation`, `ChatWorkspaceLink`,
 * `ChatIdentityLink`). An email has one account on the whole service (FR14.2 as changed
 * 2026-11-30, BR1.6): Better Auth's own unique `email` carries it, so U1's per-organisation
 * unique email is dropped. Emails are stored lower case; a "+tag" is kept (NFR5.3).
 */
export async function up(db: Kysely<unknown>) {
  await sql`
    ALTER TABLE "user"
      ADD COLUMN deactivated_at timestamptz,
      ADD COLUMN erased_at timestamptz,
      ADD CONSTRAINT user_email_lower_check CHECK (email = lower(email)),
      ADD CONSTRAINT user_erased_deactivated_check CHECK (erased_at IS NULL OR status = 'deactivated'),
      DROP CONSTRAINT user_organisation_email_key;

    ALTER TABLE groups
      ADD COLUMN role text NOT NULL DEFAULT 'Reader' CHECK (role IN ${ROLES});

    ALTER TABLE service_accounts
      ADD COLUMN purpose text NOT NULL DEFAULT 'agent' CHECK (purpose IN ('agent', 'extraction')),
      ADD COLUMN created_by text,
      ADD FOREIGN KEY (organisation_id, created_by) REFERENCES "user" (organisation_id, id);
    -- One extraction account per organisation, created with it (BR6.2).
    CREATE UNIQUE INDEX service_accounts_one_extraction
      ON service_accounts (organisation_id) WHERE purpose = 'extraction';

    CREATE TABLE invitations (
      invitation_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      organisation_id uuid NOT NULL REFERENCES organisations (organisation_id),
      email text CHECK (email = lower(email) AND char_length(email) BETWEEN 3 AND 320),
      role text NOT NULL CHECK (role IN ${ROLES}),
      status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'cancelled')),
      invited_by text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL,
      accepted_user_id text,
      -- The email is cleared only when the invited person is erased (BR3.7).
      CHECK (email IS NOT NULL OR status <> 'pending'),
      FOREIGN KEY (organisation_id, invited_by) REFERENCES "user" (organisation_id, id),
      FOREIGN KEY (organisation_id, accepted_user_id) REFERENCES "user" (organisation_id, id)
    );
    CREATE UNIQUE INDEX invitations_one_pending
      ON invitations (organisation_id, email) WHERE status = 'pending';
    CREATE INDEX invitations_email_idx ON invitations (email);

    CREATE TABLE chat_workspace_links (
      chat_workspace_link_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      organisation_id uuid NOT NULL REFERENCES organisations (organisation_id),
      platform text NOT NULL CHECK (platform IN ('slack', 'teams')),
      external_workspace_id text NOT NULL CHECK (char_length(external_workspace_id) BETWEEN 1 AND 200),
      linked_by text NOT NULL,
      linked_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (platform, external_workspace_id),
      UNIQUE (organisation_id, chat_workspace_link_id),
      FOREIGN KEY (organisation_id, linked_by) REFERENCES "user" (organisation_id, id)
    );

    CREATE TABLE chat_identity_links (
      chat_identity_link_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      organisation_id uuid NOT NULL,
      chat_workspace_link_id uuid NOT NULL,
      external_user_id text NOT NULL CHECK (char_length(external_user_id) BETWEEN 1 AND 200),
      email text NOT NULL CHECK (email = lower(email)),
      refreshed_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (chat_workspace_link_id, external_user_id),
      FOREIGN KEY (organisation_id, chat_workspace_link_id)
        REFERENCES chat_workspace_links (organisation_id, chat_workspace_link_id)
    );
    CREATE INDEX chat_identity_links_email_idx ON chat_identity_links (organisation_id, email);
  `.execute(db);
}
