/**
 * Current owners and ownership changes (BR5.0 to BR5.3, BR6.4). An item's current owners are its
 * current version's owners minus every person an ownership change removed after that version.
 */
import { sql } from 'kysely';
import type { OwnerRef } from '@ce/db/schema';
import type { OrgTransaction } from '../../db/with-organisation.ts';
import { currentOrganisation } from '../../repo/current-organisation.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** BR5.0, for each item that exists in this organisation. */
export async function currentOwners(
  trx: OrgTransaction,
  itemIds: string[],
): Promise<Map<string, OwnerRef[]>> {
  if (itemIds.length === 0) return new Map();
  const { rows } = await sql<{ itemId: string; owners: OwnerRef[]; removed: string[] }>`
    SELECT i.item_id AS "itemId", v.owners,
           coalesce(array_agg(c.removed_owner) FILTER (WHERE c.removed_owner IS NOT NULL), '{}') AS removed
      FROM items i
      JOIN item_versions v ON v.version_id = i.current_version_id
      LEFT JOIN ownership_changes c ON c.item_id = i.item_id AND c.occurred_at > v.approved_at
     WHERE i.item_id = ANY(${itemIds}::uuid[])
     GROUP BY i.item_id, v.owners
  `.execute(trx);
  return new Map(
    rows.map((r) => [
      r.itemId,
      r.owners.filter((o) => !(o.kind === 'user' && r.removed.includes(o.ref_id))),
    ]),
  );
}

/** Active people of this organisation among `ids`. */
export async function activeUserIds(trx: OrgTransaction, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await trx
    .selectFrom('user')
    .select('id')
    .where('id', 'in', ids)
    .where('status', '=', 'active')
    .where('organisation_id', '=', currentOrganisation())
    .execute();
  return new Set(rows.map((r) => r.id));
}

/** Active members of each group (groups of this organisation, by row-level security). */
async function activeMembers(trx: OrgTransaction, groupIds: string[]) {
  const ids = groupIds.filter((g) => UUID.test(g));
  if (ids.length === 0) return new Map<string, string[]>();
  const rows = await trx
    .selectFrom('group_members as m')
    .innerJoin('user as u', 'u.id', 'm.user_id')
    .select(['m.group_id', 'u.id'])
    .where('m.group_id', 'in', ids)
    .where('u.status', '=', 'active')
    .execute();
  const members = new Map<string, string[]>();
  for (const r of rows) members.set(r.group_id, [...(members.get(r.group_id) ?? []), r.id]);
  return members;
}

/** BR6.4: active people among the owners, groups expanded to active members, agents excluded. */
export async function expandToPeople(trx: OrgTransaction, owners: OwnerRef[]): Promise<string[]> {
  const users = await activeUserIds(
    trx,
    owners.filter((o) => o.kind === 'user').map((o) => o.ref_id),
  );
  const members = await activeMembers(
    trx,
    owners.filter((o) => o.kind === 'group').map((o) => o.ref_id),
  );
  return [...new Set([...users, ...[...members.values()].flat()])];
}

/** BR5.3: owned while any entry is an active person or a group with an active member. */
export async function hasActiveOwner(trx: OrgTransaction, owners: OwnerRef[]): Promise<boolean> {
  return (await expandToPeople(trx, owners)).length > 0;
}

/** Items whose current owners list `owner` (BR5.2), oldest id first. */
export async function itemsOwnedBy(trx: OrgTransaction, owner: OwnerRef): Promise<string[]> {
  const { rows } = await sql<{ itemId: string }>`
    SELECT i.item_id AS "itemId"
      FROM items i
      JOIN item_versions v ON v.version_id = i.current_version_id
     WHERE i.organisation_id = ${currentOrganisation()}
       AND v.owners @> ${JSON.stringify([owner])}::jsonb
       AND NOT (${owner.kind} = 'user' AND EXISTS (
             SELECT 1 FROM ownership_changes c
              WHERE c.item_id = i.item_id AND c.removed_owner = ${owner.ref_id}
                AND c.occurred_at > v.approved_at))
     ORDER BY i.item_id
  `.execute(trx);
  return rows.map((r) => r.itemId);
}

/** Groups the person belongs to (BR5.2: a group may have lost its last active member). */
export async function groupsOf(trx: OrgTransaction, userId: string): Promise<string[]> {
  const rows = await trx
    .selectFrom('group_members')
    .select('group_id')
    .where('user_id', '=', userId)
    .execute();
  return rows.map((r) => r.group_id);
}

export async function insertOwnershipChange(
  trx: OrgTransaction,
  c: { itemId: string; removedOwner: string; becameUnowned: boolean },
) {
  await trx
    .insertInto('ownership_changes')
    .values({
      organisation_id: currentOrganisation(),
      item_id: c.itemId,
      removed_owner: c.removedOwner,
      reason: 'owner-deactivated',
      became_unowned: c.becameUnowned,
    })
    .execute();
}

export async function listOwnershipChanges(trx: OrgTransaction, itemId: string) {
  return trx
    .selectFrom('ownership_changes')
    .select([
      'ownership_change_id as ownershipChangeId',
      'removed_owner as removedOwner',
      'reason',
      'became_unowned as becameUnowned',
      'occurred_at as occurredAt',
    ])
    .where('item_id', '=', itemId)
    .orderBy('occurred_at', 'desc')
    .execute();
}
