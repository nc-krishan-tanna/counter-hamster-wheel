/**
 * NFR13.3: the per-organisation unowned and stale gauges, refreshed by the daily check (U7 runs
 * it; until then the api refreshes them at start). Each organisation is read under its own
 * row-level security.
 */
import type { Db } from '../db/pool.ts';
import { withOrganisation } from '../db/with-organisation.ts';
import { gauge } from './metrics.ts';
import { currentOwners, expandToPeople } from './repo/owners.ts';
import { KnowledgeGraphReader } from './reader.ts';

export async function refreshKnowledgeGraphGauges(
  db: Db,
  organisationIds: string[],
  now = new Date(),
) {
  const counts: Record<string, { unowned: number; stale: number }> = {};
  for (const organisationId of organisationIds) {
    counts[organisationId] = await withOrganisation(db, organisationId, async (trx) => {
      const items = await trx
        .selectFrom('items')
        .select('item_id')
        .where('status', '=', 'active')
        .execute();
      let unowned = 0;
      for (const owners of (
        await currentOwners(
          trx,
          items.map((i) => i.item_id),
        )
      ).values())
        if ((await expandToPeople(trx, owners)).length === 0) unowned += 1;
      const stale = (await KnowledgeGraphReader.staleItems(trx, now)).length;
      return { unowned, stale };
    });
    gauge('kgUnowned', organisationId, counts[organisationId].unowned);
    gauge('kgStale', organisationId, counts[organisationId].stale);
  }
  return counts;
}
