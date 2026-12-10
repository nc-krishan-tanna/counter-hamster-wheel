import { sql, type Kysely } from 'kysely';
import { enableOrganisationPolicy } from './policy.ts';

/**
 * U17 simulation (entities.md SandboxSession, ScenarioRun; BR1.3, BR2.5; NFR14.1): a person's
 * hypothetical change with the assessment it produced, and the AI scenario runs made against it.
 * Both carry the organisation and its row-level security. `expires_at` is indexed for the expiry
 * sweep. Grants go to ce_api only; the worker gets none.
 */
export async function up(db: Kysely<unknown>) {
  await sql`
    CREATE TABLE sandbox_sessions (
      sandbox_id uuid PRIMARY KEY,
      organisation_id uuid NOT NULL REFERENCES organisations (organisation_id),
      user_id text NOT NULL,
      actor_role text NOT NULL CHECK (actor_role IN ('contributor', 'approver', 'admin')),
      changes jsonb NOT NULL,
      assessment jsonb NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      last_used_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL,
      FOREIGN KEY (organisation_id, user_id) REFERENCES "user" (organisation_id, id)
    );
  `.execute(db);
  await sql`CREATE INDEX sandbox_sessions_expires_at ON sandbox_sessions (expires_at)`.execute(db);

  await sql`
    CREATE TABLE scenario_runs (
      scenario_run_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      sandbox_id uuid NOT NULL REFERENCES sandbox_sessions (sandbox_id) ON DELETE CASCADE,
      organisation_id uuid NOT NULL REFERENCES organisations (organisation_id),
      process_item_id uuid NOT NULL,
      prompt text NOT NULL,
      status text NOT NULL CHECK (status IN ('complete', 'unavailable')),
      walkthrough text,
      citations jsonb NOT NULL DEFAULT '[]',
      citations_dropped integer NOT NULL DEFAULT 0,
      ran_at timestamptz NOT NULL DEFAULT now()
    );
  `.execute(db);
  await sql`CREATE INDEX scenario_runs_sandbox ON scenario_runs (sandbox_id)`.execute(db);

  for (const table of ['sandbox_sessions', 'scenario_runs']) {
    await enableOrganisationPolicy(db, table);
    await sql`GRANT SELECT, INSERT, UPDATE, DELETE ON ${sql.table(table)} TO ce_api`.execute(db);
  }
}
