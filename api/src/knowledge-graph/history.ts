/**
 * An item's history (W3; BR2.3, BR2.5, BR3.3): its versions, the links other items' versions
 * added to or removed from it, system ownership changes and "still correct" confirmations, newest
 * first. Each version after the first is compared with the one before, field by field and for
 * links, each difference labelled added, removed or changed in words.
 */
import { sql } from 'kysely';
import type { OwnerRef, Source } from '@ce/db/schema';
import type { OrgTransaction } from '../db/with-organisation.ts';
import { currentOrganisation } from '../repo/current-organisation.ts';
import { linksChangedIn } from './repo/links.ts';
import { listOwnershipChanges } from './repo/owners.ts';
import { listVersions, type VersionRecord } from './repo/versions.ts';

export interface Difference {
  field: string;
  change: 'added' | 'removed' | 'changed';
  before?: unknown;
  after?: unknown;
  text: string;
}

export type HistoryEntry =
  | {
      kind: 'version';
      at: Date;
      versionId: string;
      versionNumber: number;
      proposalId: string;
      proposedBy: string;
      approvedBy: string;
      reason: string;
      flags: string[];
      changes: Difference[];
    }
  | {
      kind: 'link-change';
      at: Date;
      by: string;
      change: 'added' | 'removed';
      linkType: string;
      otherItemId: string;
      text: string;
    }
  | {
      kind: 'ownership-change';
      at: Date;
      by: 'system';
      removedOwner: string;
      reason: string;
      becameUnowned: boolean;
    }
  | { kind: 'confirmation'; at: Date; by: string; versionId: string };

const LABELS: [keyof VersionRecord, string][] = [
  ['title', 'Title'],
  ['content', 'Content'],
  ['why', 'Why'],
  ['status', 'Status'],
  ['reviewPeriodDays', 'Review period (days)'],
  ['appliesTo', 'Applies to'],
  ['approvalRule', 'Approval rule'],
  ['validUntil', 'End date'],
  ['stillRelevantWhile', 'Still relevant while'],
];

const shown = (v: unknown) =>
  typeof v === 'string'
    ? v.length > 80
      ? null
      : `"${v}"`
    : typeof v === 'number'
      ? String(v)
      : null;
const empty = (v: unknown) => v === null || v === undefined || v === '';
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

function difference(
  field: string,
  label: string,
  before: unknown,
  after: unknown,
): Difference | undefined {
  if (same(before, after) || (empty(before) && empty(after))) return undefined;
  if (empty(before)) return { field, change: 'added', after, text: `${label} added.` };
  if (empty(after)) return { field, change: 'removed', before, text: `${label} removed.` };
  const [b, a] = [shown(before), shown(after)];
  return {
    field,
    change: 'changed',
    before,
    after,
    text: b && a ? `${label} changed from ${b} to ${a}.` : `${label} changed.`,
  };
}

const ownerKey = (o: OwnerRef) => `${o.kind}:${o.ref_id}`;
const manualTitles = (s: Source[]) => s.filter((x) => x.kind === 'manual').map((x) => x.title);

/**
 * BR2.3: the differences from `prev` to `v`, without links. People an ownership change already
 * removed between the two (BR5.2, its own history entry) are not reported again.
 */
export function compareVersions(
  prev: VersionRecord,
  v: VersionRecord,
  removedBetween: Set<string> = new Set(),
): Difference[] {
  const out: Difference[] = [];
  for (const [field, label] of LABELS) {
    const d = difference(field, label, prev[field], v[field]);
    if (d) out.push(d);
  }
  for (const key of new Set([...Object.keys(prev.typeFields), ...Object.keys(v.typeFields)])) {
    const d = difference(`typeFields.${key}`, key, prev.typeFields[key], v.typeFields[key]);
    if (d) out.push(d);
  }
  const before = new Set(
    prev.owners.filter((o) => !(o.kind === 'user' && removedBetween.has(o.ref_id))).map(ownerKey),
  );
  const after = new Set(v.owners.map(ownerKey));
  for (const o of after)
    if (!before.has(o))
      out.push({ field: 'owners', change: 'added', after: o, text: `Owner ${o} added.` });
  for (const o of before)
    if (!after.has(o))
      out.push({ field: 'owners', change: 'removed', before: o, text: `Owner ${o} removed.` });
  const [sb, sa] = [manualTitles(prev.sources), manualTitles(v.sources)];
  for (const t of sa)
    if (!sb.includes(t))
      out.push({ field: 'sources', change: 'added', after: t, text: `Source "${t}" added.` });
  for (const t of sb)
    if (!sa.includes(t))
      out.push({ field: 'sources', change: 'removed', before: t, text: `Source "${t}" removed.` });
  return out;
}

export async function itemHistory(trx: OrgTransaction, itemId: string): Promise<HistoryEntry[]> {
  const versions = await listVersions(trx, itemId);
  if (versions.length === 0) return [];
  const entries: HistoryEntry[] = [];
  const ownershipChanges = await listOwnershipChanges(trx, itemId);
  for (const [i, v] of versions.entries()) {
    const prev = versions[i + 1];
    const removedBetween = new Set(
      ownershipChanges
        .filter((c) => prev && c.occurredAt > prev.approvedAt && c.occurredAt <= v.approvedAt)
        .map((c) => c.removedOwner),
    );
    const changes = prev ? compareVersions(prev, v, removedBetween) : [];
    if (prev)
      for (const l of await linksChangedIn(trx, v.versionId))
        changes.push({
          field: 'links',
          change: l.change,
          [l.change === 'added' ? 'after' : 'before']: {
            linkType: l.linkType,
            itemId: l.toItemId === itemId ? l.fromItemId : l.toItemId,
          },
          text: `Link "${l.linkType}" to "${l.otherTitle}" ${l.change}.`,
        });
    entries.push({
      kind: 'version',
      at: v.approvedAt,
      versionId: v.versionId,
      versionNumber: v.versionNumber,
      proposalId: v.proposalId,
      proposedBy: v.proposedBy,
      approvedBy: v.approvedBy,
      reason: v.reason,
      flags: v.flags,
      changes,
    });
  }

  // BR3.3: links that another item's version added to or removed from this one.
  const { rows: links } = await sql<{
    at: Date;
    by: string;
    change: 'added' | 'removed';
    linkType: string;
    otherItemId: string;
    otherTitle: string;
  }>`
    SELECT v.approved_at AS at, v.approved_by AS by,
           CASE WHEN v.version_id = l.added_in_version_id THEN 'added' ELSE 'removed' END AS change,
           l.link_type AS "linkType", v.item_id AS "otherItemId", ov.title AS "otherTitle"
      FROM links l
      JOIN item_versions v ON v.version_id IN (l.added_in_version_id, l.removed_in_version_id)
      JOIN items o ON o.item_id = v.item_id
      JOIN item_versions ov ON ov.version_id = o.current_version_id
     WHERE l.organisation_id = ${currentOrganisation()}
       AND (l.from_item_id = ${itemId}::uuid OR l.to_item_id = ${itemId}::uuid)
       AND v.item_id <> ${itemId}::uuid
  `.execute(trx);
  for (const l of links)
    entries.push({
      kind: 'link-change',
      at: l.at,
      by: l.by,
      change: l.change,
      linkType: l.linkType,
      otherItemId: l.otherItemId,
      text: `Link "${l.linkType}" with "${l.otherTitle}" ${l.change}.`,
    });

  for (const c of ownershipChanges)
    entries.push({
      kind: 'ownership-change',
      at: c.occurredAt,
      by: 'system',
      removedOwner: c.removedOwner,
      reason: c.reason,
      becameUnowned: c.becameUnowned,
    });

  const confirmations = await trx
    .selectFrom('review_confirmations')
    .select(['confirmed_at as at', 'confirmed_by as by', 'version_id as versionId'])
    .where('item_id', '=', itemId)
    .execute();
  for (const c of confirmations) entries.push({ kind: 'confirmation', ...c });

  return entries.sort((a, b) => b.at.getTime() - a.at.getTime());
}
