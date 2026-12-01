import { sql, type Kysely } from 'kysely';

/**
 * NFR14.1: row-level security on one organisation table, shared by U1's and U2's migrations.
 * NULLIF turns both an unset setting (null) and a pooled connection's leftover '' into null, so a
 * forgotten organisation matches no row.
 */
export async function enableOrganisationPolicy(db: Kysely<unknown>, table: string) {
  await sql`ALTER TABLE ${sql.table(table)} ENABLE ROW LEVEL SECURITY`.execute(db);
  await sql`
    CREATE POLICY organisation_only ON ${sql.table(table)}
      USING (organisation_id = NULLIF(current_setting('app.organisation_id', true), '')::uuid)
      WITH CHECK (organisation_id = NULLIF(current_setting('app.organisation_id', true), '')::uuid)
  `.execute(db);
}
