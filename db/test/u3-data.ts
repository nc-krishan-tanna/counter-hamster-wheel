/**
 * Rows for U3's database tests, inserted as the owning role (row-level security does not limit
 * it), so each test arranges both organisations' data before acting as a product role.
 */
import type { TestDb } from '../../test/postgres.ts';
import { insertApprovedItem, type ItemFixture, type SeededOrg } from '../../test/fixtures.ts';

/** NFR14.1: the tables U3 adds, each under row-level security. */
export const U3_TABLES = [
  'item_types',
  'link_types',
  'ownership_changes',
  'review_confirmations',
  'item_search',
] as const;

/** NFR9.1: records nobody changes or deletes through the product. */
export const U3_INSERT_ONLY = [
  'item_versions',
  'item_types',
  'link_types',
  'ownership_changes',
  'review_confirmations',
] as const;

/** One item (with its search row) with an ownership change and a confirmation in `org`. */
export async function insertOneOfEachU3(t: TestDb, org: SeededOrg): Promise<ItemFixture> {
  const item = await insertApprovedItem(t, org, { title: `U3 ${org.address}` });
  const su = t.pool('ce_migrate');
  await su.query(
    `INSERT INTO ownership_changes (organisation_id, item_id, removed_owner, reason, became_unowned)
     VALUES ($1, $2, $3, 'owner-deactivated', false)`,
    [org.organisationId, item.itemId, org.ownerId],
  );
  await su.query(
    `INSERT INTO review_confirmations (organisation_id, item_id, version_id, confirmed_by)
     VALUES ($1, $2, $3, $4)`,
    [org.organisationId, item.itemId, item.versionId, org.ownerId],
  );
  // The item's search row comes from insertApprovedItem.
  return item;
}
