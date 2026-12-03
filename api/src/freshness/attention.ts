/**
 * W4 stale-and-due list (BR4.1, BR4.2, NFR4.4): the active items a person owns as a human owner,
 * directly or through a group, plus unowned items for an Approver or Admin, that are stale or due
 * within 7 days, earliest due first, at most 200 (`leftOut` counts the rest). For people only.
 */
import type { Principal } from '../access/principal.ts';
import type { Db } from '../db/pool.ts';
import { withOrganisation, type OrgTransaction } from '../db/with-organisation.ts';
import { ProblemError } from '../domain/errors.ts';
import { KnowledgeGraphReader } from '../knowledge-graph/index.ts';

const DAY_MS = 86_400_000;
const SOON_MS = 7 * DAY_MS;
const MAX_ENTRIES = 200;
const MAX_CANDIDATES = 1_000;

export interface AttentionEntry {
  itemId: string;
  title: string;
  dueAt: Date;
  state: 'stale' | 'due-soon';
}

export interface AttentionList {
  entries: AttentionEntry[];
  upToDate: boolean;
  leftOut: number;
}

/** Item ids owned by the person directly or through any of their groups, each list capped. */
async function ownedBy(trx: OrgTransaction, userId: string) {
  const ids = new Set(
    (await KnowledgeGraphReader.itemsOwnedBy(trx, { kind: 'user', ref_id: userId })).slice(
      0,
      MAX_CANDIDATES,
    ),
  );
  for (const groupId of await KnowledgeGraphReader.groupsOf(trx, userId))
    for (const id of (
      await KnowledgeGraphReader.itemsOwnedBy(trx, { kind: 'group', ref_id: groupId })
    ).slice(0, MAX_CANDIDATES))
      ids.add(id);
  return ids;
}

/** Active items due by `until` that no active person owns (BR1.4 meaning). */
async function unownedDueBy(trx: OrgTransaction, until: Date, skip: Set<string>) {
  const due = (await KnowledgeGraphReader.staleItems(trx, until))
    .map((i) => i.itemId)
    .filter((id) => !skip.has(id))
    .slice(0, MAX_CANDIDATES);
  const owners = await KnowledgeGraphReader.currentOwners(trx, due);
  const unowned: string[] = [];
  for (const id of due)
    if ((await KnowledgeGraphReader.expandToPeople(trx, owners.get(id) ?? [])).length === 0)
      unowned.push(id);
  return unowned;
}

export function createAttention(deps: { db: Db; now?: () => Date }) {
  const clock = deps.now ?? (() => new Date());

  async function list(principal: Principal): Promise<AttentionList> {
    if (principal.kind !== 'user') throw new ProblemError('forbidden');
    const now = clock();
    const soon = new Date(now.getTime() + SOON_MS);
    return withOrganisation(deps.db, principal.organisationId, async (trx) => {
      const ids = await ownedBy(trx, principal.id);
      if (principal.role === 'Approver' || principal.role === 'Admin')
        for (const id of await unownedDueBy(trx, new Date(soon.getTime() + 1), ids)) ids.add(id);
      const entries: AttentionEntry[] = [];
      for (const item of await KnowledgeGraphReader.getItems(trx, [...ids])) {
        if (item.status !== 'active' || !('lastReviewedAt' in item) || !item.lastReviewedAt)
          continue;
        const dueAt = new Date(item.lastReviewedAt.getTime() + item.reviewPeriodDays * DAY_MS);
        if (dueAt > soon) continue;
        entries.push({
          itemId: item.itemId,
          title: item.title,
          dueAt,
          state: dueAt <= now ? 'stale' : 'due-soon',
        });
      }
      entries.sort(
        (a, b) => a.dueAt.getTime() - b.dueAt.getTime() || a.itemId.localeCompare(b.itemId),
      );
      return {
        entries: entries.slice(0, MAX_ENTRIES),
        upToDate: entries.length === 0,
        leftOut: Math.max(0, entries.length - MAX_ENTRIES),
      };
    });
  }
  return { list };
}

export type Attention = ReturnType<typeof createAttention>;
