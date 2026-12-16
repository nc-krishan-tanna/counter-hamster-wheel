/**
 * U9 BR7.1 (C1 items and proposals): "Seen in N places" for everyone who can see the subject; the
 * sources and excerpts behind it only for Admins and the subject's owners or reviewers.
 */
import type { OwnerRef } from '@ce/db/schema';
import type { Principal } from '../access/principal.ts';
import type { OrgTransaction } from '../db/with-organisation.ts';
import { sightingsOf } from './repo.ts';

/**
 * Admins, people named (or in a group named) among `refs`, and Approvers when the Approver and
 * Admin pool reviews (`pool`). shortcut: a context party's owners are not looked up; add them if
 * reviewers of context-ruled items ask to see sources.
 */
export async function seesSources(
  trx: OrgTransaction,
  principal: Principal,
  refs: OwnerRef[],
  o: { pool?: boolean } = {},
) {
  if (principal.role === 'Admin') return true;
  if (principal.kind !== 'user') return false;
  if (o.pool && principal.role === 'Approver') return true;
  if (refs.some((r) => r.kind === 'user' && r.ref_id === principal.id)) return true;
  const groups = refs.filter((r) => r.kind === 'group').map((r) => r.ref_id);
  if (groups.length === 0) return false;
  const member = await trx
    .selectFrom('group_members')
    .select('group_id')
    .where('user_id', '=', principal.id)
    .where('group_id', 'in', groups)
    .executeTakeFirst();
  return member !== undefined;
}

const sourceView = (s: {
  title: string;
  url: string | null;
  excerpt: string | null;
  seenAt: Date;
}) => ({
  title: s.title,
  url: s.url,
  excerpt: s.excerpt,
  seenAt: s.seenAt,
});

/** An item's `placesSeen`, and `sightings` when `withSources`. */
export async function itemStrength(trx: OrgTransaction, itemId: string, withSources: boolean) {
  const row = await trx
    .selectFrom('item_strength')
    .select('places_seen')
    .where('item_id', '=', itemId)
    .executeTakeFirst();
  const placesSeen = row?.places_seen ?? 0;
  if (!withSources) return { placesSeen };
  return { placesSeen, sightings: (await sightingsOf(trx, 'item', itemId)).map(sourceView) };
}

/** A proposal's `sightings`: the count, and the sources when `withSources`. */
export async function proposalSightings(
  trx: OrgTransaction,
  proposalId: string,
  withSources: boolean,
) {
  const all = await sightingsOf(trx, 'proposal', proposalId);
  return withSources ? { count: all.length, sources: all.map(sourceView) } : { count: all.length };
}

/** Search hits' `placesSeen`, by item id. */
export async function placesSeenOf(trx: OrgTransaction, itemIds: string[]) {
  if (itemIds.length === 0) return new Map<string, number>();
  const rows = await trx
    .selectFrom('item_strength')
    .select(['item_id', 'places_seen'])
    .where('item_id', 'in', itemIds)
    .execute();
  return new Map(rows.map((r) => [r.item_id, r.places_seen]));
}
