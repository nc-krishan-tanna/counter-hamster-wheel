/**
 * Tenancy data access. `organisations` is outside row-level security (read to resolve an address,
 * security design); status changes, support sessions and the support log are organisation rows
 * written inside `withOrganisation`.
 */
import { sql } from 'kysely';
import type { Db } from '../db/pool.ts';
import type { OrgTransaction } from '../db/with-organisation.ts';
import { currentOrganisation } from '../repo/current-organisation.ts';
import { decodeKeyset, dropAt, encodeKeyset, pageOf } from '../repo/page.ts';

export interface OrganisationRecord {
  organisationId: string;
  name: string;
  address: string;
  status: 'active' | 'suspended';
  suspendedReason: string | null;
  hostingRegion: string | null;
}

const orgColumns = [
  'organisation_id as organisationId',
  'name',
  'address',
  'status',
  'suspended_reason as suspendedReason',
  'hosting_region as hostingRegion',
] as const;

export async function findOrganisationById(
  db: Db | OrgTransaction,
  organisationId: string,
): Promise<OrganisationRecord | undefined> {
  if (!/^[0-9a-f-]{36}$/i.test(organisationId)) return undefined;
  return db
    .selectFrom('organisations')
    .select(orgColumns)
    .where('organisation_id', '=', organisationId)
    .executeTakeFirst();
}

export async function findOrganisationRecordByAddress(db: Db, address: string) {
  return db
    .selectFrom('organisations')
    .select(orgColumns)
    .where('address', '=', address)
    .executeTakeFirst();
}

export async function addressTaken(db: Db | OrgTransaction, address: string) {
  return Boolean(
    await db
      .selectFrom('organisations')
      .select('organisation_id')
      .where('address', '=', address)
      .executeTakeFirst(),
  );
}

/**
 * Locks the organisation row for a first-run claim (BR6.9). `FOR NO KEY UPDATE` serialises two
 * claims but still lets Better Auth's own connection insert the `user` row that references it.
 */
export async function lockOrganisation(trx: OrgTransaction, organisationId: string) {
  await sql`SELECT 1 FROM organisations WHERE organisation_id = ${organisationId} FOR NO KEY UPDATE`.execute(
    trx,
  );
}

export async function setOrganisationStatus(
  trx: OrgTransaction,
  organisationId: string,
  status: 'active' | 'suspended',
  reason: string | null,
) {
  await trx
    .updateTable('organisations')
    .set({ status, suspended_reason: status === 'suspended' ? reason : null })
    .where('organisation_id', '=', organisationId)
    .execute();
}

export async function insertStatusChange(
  trx: OrgTransaction,
  c: {
    operatorId: string;
    fromStatus: 'active' | 'suspended';
    toStatus: 'active' | 'suspended';
    reason: string;
  },
) {
  await trx
    .insertInto('organisation_status_changes')
    .values({
      organisation_id: currentOrganisation(),
      operator_id: c.operatorId,
      from_status: c.fromStatus,
      to_status: c.toStatus,
      reason: c.reason,
    })
    .execute();
}

export async function insertSupportSession(
  trx: OrgTransaction,
  s: { operatorId: string; reason: string; expiresAt: Date },
) {
  return trx
    .insertInto('support_sessions')
    .values({
      organisation_id: currentOrganisation(),
      operator_id: s.operatorId,
      reason: s.reason,
      expires_at: s.expiresAt,
    })
    .returning([
      'support_session_id as supportSessionId',
      'opened_at as openedAt',
      'expires_at as expiresAt',
      'reason',
    ])
    .executeTakeFirstOrThrow();
}

export async function getSupportSession(trx: OrgTransaction, supportSessionId: string) {
  return trx
    .selectFrom('support_sessions')
    .select([
      'support_session_id as supportSessionId',
      'operator_id as operatorId',
      'reason',
      'opened_at as openedAt',
      'expires_at as expiresAt',
    ])
    .where('support_session_id', '=', supportSessionId)
    .executeTakeFirst();
}

export async function insertSupportAccess(
  trx: OrgTransaction,
  e: { supportSessionId: string; operatorId: string; subjectRef: string; reason: string },
) {
  await trx
    .insertInto('support_access_entries')
    .values({
      organisation_id: currentOrganisation(),
      support_session_id: e.supportSessionId,
      operator_id: e.operatorId,
      subject_ref: e.subjectRef,
      reason: e.reason,
    })
    .execute();
}

/** The support log, newest first (BR7.6, NFR2.3). */
export async function listSupportAccess(
  trx: OrgTransaction,
  o: { limit: number; cursor?: string },
) {
  const after = decodeKeyset(o.cursor);
  let q = trx
    .selectFrom('support_access_entries')
    .select([
      'support_access_id as supportAccessId',
      'support_session_id as supportSessionId',
      'operator_id as operatorId',
      'subject_ref as subjectRef',
      'reason',
      'opened_at as openedAt',
      sql<string>`opened_at::text`.as('at'),
    ])
    .orderBy('opened_at', 'desc')
    .orderBy('support_access_id', 'desc')
    .limit(o.limit + 1);
  if (after)
    q = q.where(
      sql<boolean>`(opened_at, support_access_id) < (${after.at}::timestamptz, ${after.id}::uuid)`,
    );
  const { items, nextCursor } = pageOf(await q.execute(), o.limit, (l) =>
    encodeKeyset(l.at, l.supportAccessId),
  );
  return { entries: items.map(dropAt), nextCursor };
}

/**
 * The operator console list (BR7.3): counts only, never titles or content. People are counted from
 * Better Auth's table (outside row-level security); items per organisation inside its own setting.
 */
export async function listOrganisationsPage(
  db: Db,
  o: { limit: number; after?: string; q?: string },
) {
  let q = db
    .selectFrom('organisations as o')
    .select([
      'o.organisation_id as organisationId',
      'o.name',
      'o.address',
      'o.status',
      (eb) =>
        eb
          .selectFrom('user as u')
          .select((e) => e.fn.countAll<string>().as('n'))
          .whereRef('u.organisation_id', '=', 'o.organisation_id')
          .as('people'),
    ])
    .orderBy('o.address')
    .limit(o.limit + 1);
  if (o.after) q = q.where('o.address', '>', o.after);
  if (o.q) {
    const like = `%${o.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    q = q.where((eb) => eb.or([eb('o.name', 'ilike', like), eb('o.address', 'ilike', like)]));
  }
  const rows = await q.execute();
  const page = rows.slice(0, o.limit);
  const organisations = [];
  for (const r of page) {
    const { items, storageBytes } = await db.transaction().execute(async (trx) => {
      await sql`SELECT set_config('app.organisation_id', ${r.organisationId}::text, true)`.execute(
        trx,
      );
      const row = await trx
        .selectFrom('items')
        .select((e) => e.fn.countAll<string>().as('n'))
        .executeTakeFirstOrThrow();
      // U19 (CC14): the bytes of the organisation's stored files, worked out on request.
      const stored = await sql<{ bytes: string }>`
        SELECT (SELECT coalesce(sum(byte_size), 0) FROM source_documents WHERE upload_object_ref IS NOT NULL)
             + (SELECT coalesce(sum(size_bytes), 0) FROM export_imports WHERE object_key IS NOT NULL)
             + (SELECT coalesce(sum(size_bytes), 0) FROM organisation_logos) AS bytes
      `.execute(trx);
      return { items: Number(row.n), storageBytes: Number(stored.rows[0]?.bytes ?? 0) };
    });
    organisations.push({ ...r, people: Number(r.people), items, storageBytes });
  }
  return {
    organisations,
    nextCursor: rows.length > o.limit ? (page.at(-1)?.address ?? null) : null,
  };
}
