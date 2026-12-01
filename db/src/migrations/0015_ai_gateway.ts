import { sql, type Kysely } from 'kysely';
import { enableOrganisationPolicy } from './policy.ts';

/** U4 (entities.md ModelChoice): the providers reached through their own SDK package. */
export const AI_PROVIDERS = ['anthropic', 'openai', 'google', 'mistral'] as const;

/** NFR14.2: U4's tables, each under row-level security on the organisation. */
export const U4_ORGANISATION_TABLES = ['ai_model_configs', 'ai_provider_credentials'] as const;

const providers = sql.join(AI_PROVIDERS.map((p) => sql.lit(p)));

/** One tier's five columns (main or light) and their checks; a light tier is all-or-nothing. */
const tier = (t: 'main' | 'light') => {
  const c = (name: string) => sql.raw(`${t}_${name}`);
  return sql`
    ${c('connection')} text CHECK (${c('connection')} IN ('provider', 'openai-compatible')),
    ${c('provider')} text CHECK (${c('provider')} IN (${providers})),
    ${c('endpoint')} text CHECK (char_length(${c('endpoint')}) BETWEEN 1 AND 2048),
    ${c('model')} text CHECK (char_length(${c('model')}) BETWEEN 1 AND 200),
    ${c('credential_id')} uuid,
    CHECK (
      ${c('connection')} IS NULL AND ${c('provider')} IS NULL AND ${c('endpoint')} IS NULL
        AND ${c('model')} IS NULL AND ${c('credential_id')} IS NULL
      OR ${c('connection')} = 'provider' AND ${c('provider')} IS NOT NULL
        AND ${c('endpoint')} IS NULL AND ${c('model')} IS NOT NULL
      OR ${c('connection')} = 'openai-compatible' AND ${c('provider')} IS NULL
        AND ${c('endpoint')} IS NOT NULL AND ${c('model')} IS NOT NULL
    ),
    FOREIGN KEY (organisation_id, ${c('credential_id')})
      REFERENCES ai_provider_credentials (organisation_id, id)
  `;
};

/**
 * U4 AI gateway (entities.md ModelConfig, ProviderCredential; NFR5.1, NFR14.2): each
 * organisation's model settings and its provider keys, sealed with AES-256-GCM (version, nonce,
 * ciphertext and tag kept apart). Grants go to ce_api only; the worker gets none.
 */
export async function up(db: Kysely<unknown>) {
  await sql`
    CREATE TABLE ai_provider_credentials (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      organisation_id uuid NOT NULL REFERENCES organisations (organisation_id),
      key_version integer NOT NULL CHECK (key_version >= 1),
      nonce bytea NOT NULL,
      ciphertext bytea NOT NULL,
      auth_tag bytea NOT NULL,
      needs_reentry boolean NOT NULL DEFAULT false,
      created_by text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (organisation_id, id),
      FOREIGN KEY (organisation_id, created_by) REFERENCES "user" (organisation_id, id)
    );
  `.execute(db);

  await sql`
    CREATE TABLE ai_model_configs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      organisation_id uuid NOT NULL UNIQUE REFERENCES organisations (organisation_id),
      ${tier('main')},
      ${tier('light')},
      status text NOT NULL DEFAULT 'untested' CHECK (status IN ('untested', 'passing', 'failing')),
      last_tested_at timestamptz,
      last_test_result jsonb,
      updated_by text NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now(),
      created_at timestamptz NOT NULL DEFAULT now(),
      CHECK (main_connection IS NOT NULL),
      FOREIGN KEY (organisation_id, updated_by) REFERENCES "user" (organisation_id, id)
    );
  `.execute(db);

  for (const table of U4_ORGANISATION_TABLES) await enableOrganisationPolicy(db, table);

  await sql`
    GRANT SELECT, INSERT, UPDATE, DELETE ON ai_model_configs, ai_provider_credentials TO ce_api;
  `.execute(db);
}
