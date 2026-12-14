/**
 * Approval parties (BR2.2; security design, "Parties per context rule"): which owner entries must
 * approve a revision, built from U3's `approvalPartiesFor` so they never disagree with
 * `approversFor`. Called on raise, resubmit, rebase and reroute.
 */
import type { OwnerKind, ProposalChanges } from '@ce/db/schema';
import type { OrgTransaction } from '../db/with-organisation.ts';
import { approverIds } from '../identity/index.ts';
import { approvalPartiesFor, KnowledgeGraphReader } from '../knowledge-graph/index.ts';
import {
  deleteParties,
  insertParties,
  listParties,
  satisfyParties,
  type NewParty,
  type PartyRow,
} from './repo.ts';

export type { PartyRow };

/** `Map.groupBy` is not in this project's TypeScript library target. */
export function groupBy<T, K>(list: T[], key: (t: T) => K): Map<K, T[]> {
  const out = new Map<K, T[]>();
  for (const t of list) out.set(key(t), [...(out.get(key(t)) ?? []), t]);
  return out;
}

interface PartyTarget {
  kind: string;
  itemId: string;
  changes: ProposalChanges;
}

const contextOf = (c: ProposalChanges) =>
  c.addLinks?.find((l) => l.linkType === 'in-context')?.toItemId ?? null;

/** The parties of one item (the table in the security design); never none: the pool is the last resort. */
async function partiesOfItem(
  trx: OrgTransaction,
  itemId: string,
  target: Parameters<typeof approvalPartiesFor>[1],
): Promise<NewParty[]> {
  const ap = await approvalPartiesFor(trx, target);
  const entry = (p: { ownerKind: OwnerKind & ('user' | 'group'); ownerRef: string }): NewParty => ({
    itemId,
    ownerKind: p.ownerKind,
    ownerRef: p.ownerRef,
  });
  const out: NewParty[] =
    ap.rule === 'context-owners-only' ? ap.contextParties.map(entry) : ap.itemParties.map(entry);
  if (ap.rule === 'item-or-context-owners' && ap.contextParties.length > 0 && ap.contextItemId)
    out.push({ itemId, ownerKind: 'context', ownerRef: ap.contextItemId });
  return out.length > 0 ? out : [{ itemId, ownerKind: 'pool', ownerRef: null }];
}

/** The parties of a proposal's current revision: one set per affected item (both ends of a link). */
export async function buildParties(trx: OrgTransaction, p: PartyTarget): Promise<NewParty[]> {
  if (p.kind === 'reassess')
    return [{ itemId: p.itemId, ownerKind: 'context', ownerRef: p.itemId }];
  if (p.kind === 'create')
    return partiesOfItem(trx, p.itemId, {
      owners: p.changes.owners ?? [],
      contextId: contextOf(p.changes),
    });
  const ends = new Set([p.itemId]);
  if (p.kind === 'add-link' || p.kind === 'remove-link')
    for (const l of [...(p.changes.addLinks ?? []), ...(p.changes.removeLinks ?? [])])
      ends.add(l.toItemId);
  const out: NewParty[] = [];
  for (const itemId of [...ends].sort())
    out.push(...(await partiesOfItem(trx, itemId, { itemId })));
  return out;
}

/**
 * The context whose approval rule governs the proposal, and the people who own it (BR8.3).
 * Neither for a re-assess request, which has no governing context of its own.
 */
export async function governingContext(trx: OrgTransaction, p: PartyTarget) {
  if (p.kind === 'reassess') return { contextId: null, ownerIds: new Set<string>() };
  const ap = await approvalPartiesFor(
    trx,
    p.kind === 'create'
      ? { owners: p.changes.owners ?? [], contextId: contextOf(p.changes) }
      : { itemId: p.itemId },
  );
  return {
    contextId: ap.governingContextId,
    ownerIds: new Set(ap.contextParties.flatMap((x) => x.people)),
  };
}

/** An item is satisfied by its context party, or by every one of its other parties; never by none. */
export function isSatisfied(parties: PartyRow[]): boolean {
  const byItem = groupBy(parties, (p) => p.itemId);
  if (byItem.size === 0) return false;
  return [...byItem.values()].every((list) => {
    const done = (p: PartyRow) => p.satisfiedByApprovalId !== null;
    const others = list.filter((p) => p.ownerKind !== 'context');
    return (
      list.some((p) => p.ownerKind === 'context' && done(p)) ||
      (others.length > 0 && others.every(done))
    );
  });
}

async function canSatisfy(trx: OrgTransaction, party: PartyRow, userId: string) {
  const read = KnowledgeGraphReader;
  switch (party.ownerKind) {
    case 'pool':
      return (await approverIds(trx)).includes(userId);
    case 'context': {
      const owners = (await read.currentOwners(trx, [party.ownerRef ?? ''])).get(
        party.ownerRef ?? '',
      );
      return (await read.expandToPeople(trx, owners ?? [])).includes(userId);
    }
    default:
      return (
        await read.expandToPeople(trx, [{ kind: party.ownerKind, ref_id: party.ownerRef ?? '' }])
      ).includes(userId);
  }
}

/** The parties still waiting that this person can satisfy; one decision satisfies them all. */
export async function openPartiesFor(trx: OrgTransaction, parties: PartyRow[], userId: string) {
  const mine: PartyRow[] = [];
  for (const p of parties)
    if (!p.satisfiedByApprovalId && (await canSatisfy(trx, p, userId))) mine.push(p);
  return mine;
}

/** The stored parties of the current revision; worked out and stored when there are none yet. */
export async function ensureParties(
  trx: OrgTransaction,
  p: PartyTarget & { proposalId: string; revision: number },
): Promise<PartyRow[]> {
  const stored = await listParties(trx, p.proposalId, p.revision);
  if (stored.length > 0) return stored;
  await insertParties(trx, p.proposalId, p.revision, await buildParties(trx, p));
  return listParties(trx, p.proposalId, p.revision);
}

/**
 * Works the parties out again (resubmit, rebase, reroute): parties that still exist keep the
 * approval that satisfied them; the others are replaced. Idempotent.
 */
export async function replaceParties(
  trx: OrgTransaction,
  p: PartyTarget & { proposalId: string; revision: number },
  options: { keepApprovals: boolean },
): Promise<PartyRow[]> {
  const stored = await listParties(trx, p.proposalId, p.revision);
  const old = options.keepApprovals ? stored : [];
  const same = (a: NewParty, b: NewParty) =>
    a.itemId === b.itemId && a.ownerKind === b.ownerKind && a.ownerRef === b.ownerRef;
  const built = await buildParties(trx, p);
  // BR6.1: an approval already given stays and still counts, so its party stays too.
  const next = [
    ...built,
    ...old
      .filter((o) => o.satisfiedByApprovalId && !built.some((b) => same(o, b)))
      .map((o) => ({ itemId: o.itemId, ownerKind: o.ownerKind, ownerRef: o.ownerRef })),
  ];
  const unchanged =
    stored.length === next.length && next.every((n) => stored.some((s) => same(s, n)));
  if (unchanged) return stored;
  await deleteParties(trx, p.proposalId, p.revision);
  await insertParties(trx, p.proposalId, p.revision, next);
  const fresh = await listParties(trx, p.proposalId, p.revision);
  const byApproval = groupBy(
    fresh.flatMap((n) => {
      const was = old.find((o) => same(o, n) && o.satisfiedByApprovalId);
      return was?.satisfiedByApprovalId
        ? [{ partyId: n.partyId, approvalId: was.satisfiedByApprovalId }]
        : [];
    }),
    (x) => x.approvalId,
  );
  for (const [approvalId, list] of byApproval)
    await satisfyParties(
      trx,
      list.map((x) => x.partyId),
      approvalId,
    );
  return listParties(trx, p.proposalId, p.revision);
}
