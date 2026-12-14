import { sql, type Kysely } from 'kysely';
import { enableOrganisationPolicy } from './policy.ts';

/** NFR14.1: U14's four tables, each under row-level security on the organisation. */
export const U14_ORGANISATION_TABLES = [
  'conversations',
  'conversation_messages',
  'ask_settings',
  'life_summaries',
] as const;

/**
 * U14 knowledge query (entities.md Conversation, ConversationMessage, AskSettings, LifeSummary;
 * BR5.4, BR5.6, BR6.2, BR7.4; NFR14.1). A person's Ask conversations and their messages, the
 * organisation's retention setting and the stored AI life summaries. Conversations are indexed for
 * the person's list and for the expiry sweep (scalability design). The partial unique index on
 * `responds_to` keeps one reply per impact message even with two concurrent "yes" clicks (BR5.4).
 * Grants go to ce_api only; the worker gets none.
 */
export async function up(db: Kysely<unknown>) {
  await sql`
    CREATE TABLE conversations (
      conversation_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      organisation_id uuid NOT NULL REFERENCES organisations (organisation_id),
      user_id text NOT NULL,
      title text CHECK (char_length(title) <= 120),
      created_at timestamptz NOT NULL DEFAULT now(),
      last_message_at timestamptz NOT NULL DEFAULT now(),
      FOREIGN KEY (organisation_id, user_id) REFERENCES "user" (organisation_id, id)
    );
    CREATE INDEX conversations_owner_idx ON conversations (organisation_id, user_id, last_message_at);
    CREATE INDEX conversations_expiry_idx ON conversations (organisation_id, last_message_at);
  `.execute(db);

  await sql`
    CREATE TABLE conversation_messages (
      message_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      conversation_id uuid NOT NULL REFERENCES conversations (conversation_id) ON DELETE CASCADE,
      organisation_id uuid NOT NULL REFERENCES organisations (organisation_id),
      position integer NOT NULL CHECK (position >= 1),
      author text NOT NULL CHECK (author IN ('person', 'engine')),
      kind text NOT NULL CHECK (kind IN ('question', 'change-description', 'answer', 'no-match',
        'unavailable', 'impact', 'draft-ready', 'not-allowed', 'draft-declined')),
      text text NOT NULL CHECK (char_length(text) <= 2000),
      citations jsonb,
      citations_dropped integer CHECK (citations_dropped >= 0),
      results jsonb,
      gap_offer jsonb,
      proposed_change jsonb,
      assessment jsonb,
      draft_id uuid,
      responds_to uuid REFERENCES conversation_messages (message_id) ON DELETE CASCADE,
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (conversation_id, position)
    );
    CREATE UNIQUE INDEX conversation_messages_one_reply ON conversation_messages (responds_to)
      WHERE responds_to IS NOT NULL;
  `.execute(db);

  await sql`
    CREATE TABLE ask_settings (
      organisation_id uuid PRIMARY KEY REFERENCES organisations (organisation_id),
      conversation_retention_days integer NOT NULL DEFAULT 7
        CHECK (conversation_retention_days BETWEEN 1 AND 90),
      updated_by text,
      updated_at timestamptz
    );
  `.execute(db);

  await sql`
    CREATE TABLE life_summaries (
      organisation_id uuid NOT NULL REFERENCES organisations (organisation_id),
      item_id uuid NOT NULL REFERENCES items (item_id),
      history_mark text NOT NULL,
      overview text NOT NULL CHECK (char_length(overview) <= 1500),
      entries jsonb NOT NULL,
      generated_at timestamptz NOT NULL,
      PRIMARY KEY (organisation_id, item_id)
    );
  `.execute(db);

  for (const table of U14_ORGANISATION_TABLES) {
    await enableOrganisationPolicy(db, table);
    await sql`GRANT SELECT, INSERT, UPDATE, DELETE ON ${sql.table(table)} TO ce_api`.execute(db);
  }
}
