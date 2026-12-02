/**
 * Blast radius (BR1.1 to BR1.3, BR6.1, NFR5.5): the items a change touches directly and the items
 * one link further, read through U3's `KnowledgeGraphReader` only, with one `neighbours` call at
 * depth 2 and one `getItems` call for every change of the request.
 */
import type { OrgTransaction } from '../db/with-organisation.ts';
import { KnowledgeGraphReader } from '../knowledge-graph/index.ts';
import type { ProposedChange } from './types.ts';

/** The fields of an item U5 uses: never its sources or excerpts (BR2.5, NFR5.3). */
export interface ReadItem {
  itemId: string;
  type: string;
  status: 'active' | 'archived';
  title: string;
  content: string;
  /** Set only when the item carries its own approval rule (a context, BR3.3). */
  approvalRule: string | null;
}

export interface BlastRadius {
  /** The existing, unarchived items the changes touch, in request order. */
  changed: ReadItem[];
  directlyAffected: string[];
  oneLinkFurther: string[];
  /** Every item read, by id: changed, directly affected and one further. */
  items: Map<string, ReadItem>;
  /** Live links per changed item (BR3.3: archiving an item that has live links). */
  liveLinks: Map<string, number>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** BR6.1: an id that cannot be an item is simply not found. */
export const isItemId = (id: unknown): id is string => typeof id === 'string' && UUID.test(id);

const unique = (ids: string[]) => [...new Set(ids)];

/**
 * U3 `getItems` with no version or time: current, unarchived items only, by id. (Its return type
 * also covers a single version's record, which carries no item type; those never arrive here.)
 */
export async function readActiveItems(
  trx: OrgTransaction,
  itemIds: string[],
): Promise<Map<string, ReadItem>> {
  if (itemIds.length === 0) return new Map();
  const records = await KnowledgeGraphReader.getItems(trx, itemIds);
  const items = new Map<string, ReadItem>();
  for (const r of records)
    if ('type' in r && r.status === 'active')
      items.set(r.itemId, {
        itemId: r.itemId,
        type: r.type,
        status: r.status,
        title: r.title,
        content: r.content,
        approvalRule: r.approvalRule,
      });
  return items;
}

export async function blastRadius(
  trx: OrgTransaction,
  changes: ProposedChange[],
): Promise<BlastRadius> {
  const changedIds = unique(
    changes
      .filter((c) => c.action !== 'create')
      .map((c) => c.itemId)
      .filter(isItemId),
  );
  const changedSet = new Set(changedIds);
  const namedIds = unique(changes.flatMap((c) => c.links ?? []))
    .filter(isItemId)
    .filter((id) => !changedSet.has(id));
  const start = [...changedIds, ...namedIds];
  const empty: BlastRadius = {
    changed: [],
    directlyAffected: [],
    oneLinkFurther: [],
    items: new Map(),
    liveLinks: new Map(),
  };
  if (start.length === 0) return empty;

  const found = await KnowledgeGraphReader.neighbours(trx, start, 2);
  // Row-level security already hides other organisations' items (BR6.1); archived ones drop.
  const items = await readActiveItems(trx, unique([...start, ...found.itemIds]));

  const adjacent = new Map<string, Set<string>>();
  const touch = (a: string, b: string) => {
    let set = adjacent.get(a);
    if (!set) adjacent.set(a, (set = new Set()));
    set.add(b);
  };
  for (const l of found.links) {
    touch(l.fromItemId, l.toItemId);
    touch(l.toItemId, l.fromItemId);
  }
  const nextTo = (id: string, group: Set<string>) =>
    [...(adjacent.get(id) ?? [])].some((other) => group.has(other));

  // BR1.1: neighbours of the changed items, then the items named in the changes' links.
  const direct = unique([
    ...found.itemIds.filter((id) => nextTo(id, changedSet)),
    ...namedIds,
  ]).filter((id) => items.has(id) && !changedSet.has(id));
  const directSet = new Set(direct);
  // BR1.2: neighbours of the directly affected items not already listed.
  const further = found.itemIds.filter(
    (id) => items.has(id) && !changedSet.has(id) && !directSet.has(id) && nextTo(id, directSet),
  );

  const changed = changedIds.flatMap((id) => {
    const item = items.get(id);
    return item ? [item] : [];
  });
  const liveLinks = new Map(
    changed.map((c) => [
      c.itemId,
      found.links.filter((l) => l.fromItemId === c.itemId || l.toItemId === c.itemId).length,
    ]),
  );
  return { changed, directlyAffected: direct, oneLinkFurther: further, items, liveLinks };
}
