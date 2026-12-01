import { sql, type Kysely } from 'kysely';

/**
 * Upgraded installs behave like fresh ones (BR5.1 with U2's canOwn): a group named in any item's
 * current owners is raised from Reader to Contributor, because it held ownership in U1, before
 * U2 gave every existing group the Reader role, and a Reader group may no longer own. Groups that
 * own nothing keep their role. Idempotent: a second run finds no Reader owner group.
 */
export async function up(db: Kysely<unknown>) {
  await sql`
    UPDATE groups g
       SET role = 'Contributor'
     WHERE g.role = 'Reader'
       AND EXISTS (
             SELECT 1
               FROM items i
               JOIN item_versions v ON v.version_id = i.current_version_id
              WHERE i.organisation_id = g.organisation_id
                AND v.owners @> jsonb_build_array(
                      jsonb_build_object('kind', 'group', 'ref_id', g.group_id::text)))
  `.execute(db);
}
