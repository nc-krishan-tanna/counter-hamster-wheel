/**
 * U19 data access (CC5 to CC8, CC12): the owner-picker directory, a person's ownership, pending
 * invitations, uploaded logos and the setup guide. Every function runs inside the caller's
 * `withOrganisation` transaction, so row-level security applies; tables outside it (`"user"`,
 * `organisations`) are filtered on the transaction's organisation explicitly.
 */
import { sql } from 'kysely';
import type { OrganisationLogosTable } from '@ce/db/schema';
import type { OrgTransaction } from '../db/with-organisation.ts';
import { isUuid } from '../domain/proposal-schema.ts';
import { currentOrganisation } from '../repo/current-organisation.ts';
import { decodeKeyset, dropAt, encodeKeyset, pageOf } from '../repo/page.ts';

/** CC5: at most this many entries per search. */
export const DIRECTORY_LIMIT = 20;
/** CC6: titles listed in the deactivation confirmation. */
export const OWNERSHIP_TITLES = 20;

export interface DirectoryEntry {
  kind: 'person' | 'group';
  id: string;
  name: string;
  canOwn: boolean;
}

/** `q` as a case-blind name prefix for LIKE, with `\`, `%` and `_` taken literally. */
const prefixOf = (q: string) => `${q.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/** The two directory queries, unexecuted (index-plan tests use them as they are). */
export function directoryQueries(trx: OrgTransaction, q: string) {
  const like = prefixOf(q);
  const people = trx
    .selectFrom('user as u')
    .select([
      'u.id',
      'u.name',
      'u.role',
      (eb) =>
        eb
          .selectFrom('group_members as m')
          .innerJoin('groups as g', 'g.group_id', 'm.group_id')
          .select((e) => e.fn.agg<string[]>('array_agg', ['g.role']).as('r'))
          .whereRef('m.user_id', '=', 'u.id')
          .as('groupRoles'),
    ])
    .where('u.organisation_id', '=', currentOrganisation())
    .where(sql<boolean>`lower(u.name) LIKE ${like}`)
    .where('u.status', '=', 'active')
    .orderBy(sql`lower(u.name)`)
    .limit(DIRECTORY_LIMIT);
  const groups = trx
    .selectFrom('groups')
    .select(['group_id', 'name', 'role'])
    .where('organisation_id', '=', currentOrganisation())
    .where(sql<boolean>`lower(name) LIKE ${like}`)
    .orderBy(sql`lower(name)`)
    .limit(DIRECTORY_LIMIT);
  return { people, groups };
}

/**
 * CC5: active people and groups whose name starts with `q`, groups first, then by name. A Reader
 * (own role and every group role Reader) or a Reader group cannot own (BR2.4).
 */
export async function searchDirectory(trx: OrgTransaction, q: string): Promise<DirectoryEntry[]> {
  const { people, groups } = directoryQueries(trx, q);
  const byName = (a: DirectoryEntry, b: DirectoryEntry) =>
    a.name.toLowerCase().localeCompare(b.name.toLowerCase());
  const g = (await groups.execute()).map((r): DirectoryEntry => ({
    kind: 'group',
    id: r.group_id,
    name: r.name,
    canOwn: r.role !== 'Reader',
  }));
  const p = (await people.execute()).map((r): DirectoryEntry => ({
    kind: 'person',
    id: r.id,
    name: r.name,
    canOwn: [r.role, ...(r.groupRoles ?? [])].some((role) => role !== 'Reader'),
  }));
  return [...g.sort(byName), ...p.sort(byName)].slice(0, DIRECTORY_LIMIT);
}

/** CC6: the items whose current version names the person as an owner (U3's ownership rule). */
export function ownedItemsQuery(trx: OrgTransaction, userId: string) {
  const owner = JSON.stringify([{ kind: 'user', ref_id: userId }]);
  return trx
    .selectFrom('items as i')
    .innerJoin('item_versions as v', 'v.version_id', 'i.current_version_id')
    .select(['i.item_id as itemId', 'v.title', sql<string>`count(*) OVER ()`.as('total')])
    .where('i.organisation_id', '=', currentOrganisation())
    .where('i.status', '=', 'active')
    .where(sql<boolean>`v.owners @> ${owner}::jsonb`)
    .where(
      sql<boolean>`NOT EXISTS (
        SELECT 1 FROM ownership_changes c
         WHERE c.item_id = i.item_id AND c.removed_owner = ${userId} AND c.occurred_at > v.approved_at)`,
    )
    .orderBy('v.title')
    .orderBy('i.item_id')
    .limit(OWNERSHIP_TITLES);
}

/** CC6: open or out-of-date proposals still waiting for this person's own approval. */
export function waitingProposalsQuery(trx: OrgTransaction, userId: string) {
  return trx
    .selectFrom('approval_parties as ap')
    .innerJoin('proposals as p', (j) =>
      j.onRef('p.proposal_id', '=', 'ap.proposal_id').onRef('p.revision', '=', 'ap.revision'),
    )
    .select(sql<string>`count(DISTINCT ap.proposal_id)`.as('n'))
    .where('ap.organisation_id', '=', currentOrganisation())
    .where('ap.owner_kind', '=', 'user')
    .where('ap.owner_ref', '=', userId)
    .where('ap.satisfied_by_approval_id', 'is', null)
    .where('p.status', 'in', ['open', 'out-of-date']);
}

/** CC6: null when the person is not one of this organisation's. */
export async function ownershipOf(trx: OrgTransaction, userId: string) {
  const person = await trx
    .selectFrom('user')
    .select('id')
    .where('id', '=', userId)
    .where('organisation_id', '=', currentOrganisation())
    .executeTakeFirst();
  if (!person) return null;
  const items = await ownedItemsQuery(trx, userId).execute();
  const waiting = await waitingProposalsQuery(trx, userId).executeTakeFirstOrThrow();
  return {
    itemCount: Number(items[0]?.total ?? 0),
    items: items.map((r) => ({ itemId: r.itemId, title: r.title })),
    waitingProposalCount: Number(waiting.n),
  };
}

/** CC12: pending invitations, newest first, keyset-paged on (created_at, invitation_id). */
export function pendingInvitationsQuery(
  trx: OrgTransaction,
  o: { limit: number; cursor?: string },
) {
  const after = decodeKeyset(o.cursor);
  let q = trx
    .selectFrom('invitations')
    .select([
      'invitation_id as invitationId',
      'email',
      'role',
      'created_at as sentAt',
      'expires_at as expiresAt',
      sql<string>`created_at::text`.as('at'),
    ])
    .where('organisation_id', '=', currentOrganisation())
    .where('status', '=', 'pending')
    .orderBy('created_at', 'desc')
    .orderBy('invitation_id', 'desc')
    .limit(o.limit + 1);
  if (after)
    q = q.where(
      sql<boolean>`(created_at, invitation_id) < (${after.at}::timestamptz, ${after.id}::uuid)`,
    );
  return q;
}

export async function pendingInvitations(
  trx: OrgTransaction,
  o: { limit: number; cursor?: string },
) {
  const { items, nextCursor } = pageOf(
    await pendingInvitationsQuery(trx, o).execute(),
    o.limit,
    (l) => encodeKeyset(l.at, l.invitationId),
  );
  return { invitations: items.map(dropAt), nextCursor };
}

// ---------- logos (CC7) ----------

export interface LogoRow {
  logoId: string;
  objectKey: string;
  contentType: OrganisationLogosTable['content_type'];
  sizeBytes: number;
}

const logoColumns = [
  'logo_id as logoId',
  'object_key as objectKey',
  'content_type as contentType',
  'size_bytes as sizeBytes',
] as const;

export async function insertLogo(trx: OrgTransaction, logo: Omit<LogoRow, 'logoId'>) {
  return trx
    .insertInto('organisation_logos')
    .values({
      organisation_id: currentOrganisation(),
      object_key: logo.objectKey,
      content_type: logo.contentType,
      size_bytes: logo.sizeBytes,
    })
    .returning(logoColumns)
    .executeTakeFirstOrThrow();
}

export async function findLogo(trx: OrgTransaction, logoId: string) {
  if (!isUuid(logoId)) return undefined;
  return trx
    .selectFrom('organisation_logos')
    .select(logoColumns)
    .where('logo_id', '=', logoId)
    .executeTakeFirst();
}

/** Deletes every logo row of the organisation but `keepId` (none when null); returns their keys. */
export async function removeLogosExcept(trx: OrgTransaction, keepId: string | null) {
  let q = trx.deleteFrom('organisation_logos');
  if (keepId) q = q.where('logo_id', '<>', keepId);
  const rows = await q.returning('object_key').execute();
  return rows.map((r) => r.object_key);
}

// ---------- setup guide (CC8) and first run (CC9) ----------

/** CC9: self-hosted first-run setup is open while the organisation has no Admin (as BR6.9). */
export async function hasNoAdmin(trx: OrgTransaction) {
  const admin = await trx
    .selectFrom('user')
    .select('id')
    .where('organisation_id', '=', currentOrganisation())
    .where('role', '=', 'Admin')
    .executeTakeFirst();
  return !admin;
}

export async function readSetupGuide(trx: OrgTransaction) {
  return trx
    .selectFrom('organisations')
    .select(['setup_guide_step as setupStep', 'setup_guide_completed_at as setupCompletedAt'])
    .where('organisation_id', '=', currentOrganisation())
    .executeTakeFirstOrThrow();
}

export async function writeSetupGuide(
  trx: OrgTransaction,
  change: { step?: number; completedAt?: Date },
) {
  await trx
    .updateTable('organisations')
    .set({
      ...(change.step !== undefined ? { setup_guide_step: change.step } : {}),
      ...(change.completedAt ? { setup_guide_completed_at: change.completedAt } : {}),
    })
    .where('organisation_id', '=', currentOrganisation())
    .execute();
}
