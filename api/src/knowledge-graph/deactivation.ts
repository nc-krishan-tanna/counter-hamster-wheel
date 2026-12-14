/**
 * The `user.deactivated` job (W4; BR5.0, BR5.2, BR5.3; NFR10.3). Takes the person off the current
 * owners of every item that lists them, recording a system ownership change, and notifies U2's
 * approvers once for each item left with no active owner, including items of a group that has
 * just lost its last active member. Every item row is locked first, once, in ascending id order
 * across both cases, so the job and an approval of the same item run one after the other; a repeat
 * finds nothing left to do. U6 (BR6.1): the items it changed are passed to an injected `reroute`,
 * in the same transaction, so waiting proposals follow the owners who left.
 */
import type { OwnerRef } from '@ce/db/schema';
import type { Db } from '../db/pool.ts';
import { withOrganisation, type OrgTransaction } from '../db/with-organisation.ts';
import type { Notify } from '../deps.ts';
import { approverIds } from '../identity/index.ts';
import { count } from './metrics.ts';
import {
  currentOwners,
  expandToPeople,
  groupsOf,
  insertOwnershipChange,
  itemsOwnedBy,
} from './repo/owners.ts';
import { lockItem } from './repo/versions.ts';

export const UNOWNED_NOTICE = 'item.unowned';

export async function handleUserDeactivated(
  deps: {
    db: Db;
    notify: Notify;
    reroute?: (trx: OrgTransaction, itemIds: string[]) => Promise<unknown>;
  },
  job: { organisationId: string; payload: object },
) {
  const userId = (job.payload as { userId?: unknown }).userId;
  if (typeof userId !== 'string' || userId.length === 0)
    throw Object.assign(new Error('user.deactivated needs a userId'), {
      code: 'invalid-payload',
      retryable: false,
    });

  await withOrganisation(deps.db, job.organisationId, async (trx) => {
    const status = await trx
      .selectFrom('user')
      .select('status')
      .where('id', '=', userId)
      .where('organisation_id', '=', job.organisationId)
      .executeTakeFirst();
    // Not this organisation's person, or reactivated since: nothing to do.
    if (status?.status !== 'deactivated') return;
    const approvers = await approverIds(trx);
    const notifyUnowned = async (itemId: string) => {
      for (const id of approvers)
        await deps.notify.notify(trx, id, UNOWNED_NOTICE, `item:${itemId}`);
    };
    const person: OwnerRef = { kind: 'user', ref_id: userId };

    // Both loops' items, found first and locked once in ascending id order.
    const direct = await itemsOwnedBy(trx, person);
    // BR5.2: a group the person was in that has no active member left.
    const emptied: string[] = [];
    for (const groupId of await groupsOf(trx, userId)) {
      const group: OwnerRef = { kind: 'group', ref_id: groupId };
      if ((await expandToPeople(trx, [group])).length > 0) continue;
      emptied.push(...(await itemsOwnedBy(trx, group)));
    }
    const locked = new Set<string>();
    for (const itemId of [...new Set([...direct, ...emptied])].sort())
      if (await lockItem(trx, itemId)) locked.add(itemId);
    const changed: string[] = [];

    for (const itemId of direct) {
      if (!locked.has(itemId)) continue;
      const owners = (await currentOwners(trx, [itemId])).get(itemId) ?? [];
      if (!owners.some((o) => o.kind === 'user' && o.ref_id === userId)) continue;
      const remaining = owners.filter((o) => !(o.kind === 'user' && o.ref_id === userId));
      const becameUnowned = (await expandToPeople(trx, remaining)).length === 0;
      await insertOwnershipChange(trx, { itemId, removedOwner: userId, becameUnowned });
      count('kgOwnerRemoved');
      changed.push(itemId);
      if (becameUnowned) await notifyUnowned(itemId);
    }

    // shortcut: no record marks these notices sent, so a retried job can notify again for a
    // group-owned item; U7's Notify (deduplicating notices) replaces the placeholder.
    for (const itemId of emptied) {
      if (!locked.has(itemId)) continue;
      const owners = (await currentOwners(trx, [itemId])).get(itemId) ?? [];
      // An item the person also owned directly was handled (and notified) above.
      if (owners.some((o) => o.kind === 'user' && o.ref_id === userId)) continue;
      changed.push(itemId);
      if ((await expandToPeople(trx, owners)).length === 0) await notifyUnowned(itemId);
    }

    if (changed.length > 0) await deps.reroute?.(trx, [...new Set(changed)].sort());
  });
}
