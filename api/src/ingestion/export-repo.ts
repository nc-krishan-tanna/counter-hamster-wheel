/**
 * U13 data access for export imports (entities ExportImport; BR5.1, BR5.3, BR5.4, BR6.1;
 * security design, Run lifecycle). Every statement runs inside the caller's `withOrganisation`
 * transaction, so row-level security limits it to that organisation (NFR14.7).
 */
import { sql } from 'kysely';
import type {
  ExportCounts,
  ExportImportStatus,
  ExportProblem,
  ExportProblems,
  ExportProject,
} from '@ce/db/schema';
import type { OrgTransaction } from '../db/with-organisation.ts';
import { currentOrganisation } from '../repo/current-organisation.ts';

export type Status = ExportImportStatus;

const HOUR = 3_600_000;
/** BR5.4: a scan or an import running longer than this is stale. */
export const STALE_RUNNING_MS = 2 * HOUR;
/** BR5.4: projects not chosen within this are expired. */
export const STALE_CHOOSING_MS = 7 * 24 * HOUR;
/** BR5.1: open imports allowed per connection and per person. */
export const MAX_OPEN_PER_CONNECTION = 3;
export const MAX_OPEN_PER_PERSON = 1;
/** BR5.3: problems kept per import. */
export const MAX_PROBLEMS = 1_000;

const OPEN: Status[] = ['scanning', 'choosing', 'importing'];
export const TERMINAL: readonly Status[] = ['done', 'refused', 'failed'];
/** The only status changes there are (entities ExportImport, lifecycle). */
const EDGES: Record<Status, readonly Status[]> = {
  scanning: ['choosing', 'refused', 'failed'],
  choosing: ['importing', 'failed'],
  importing: ['done', 'failed'],
  done: [],
  refused: [],
  failed: [],
};

/** `alreadyLeftOut`: problems the worker counted but did not send. */
export function keepProblems(
  problems: readonly ExportProblem[],
  alreadyLeftOut = 0,
): ExportProblems {
  return {
    items: problems.slice(0, MAX_PROBLEMS),
    more: Math.max(0, problems.length - MAX_PROBLEMS) + alreadyLeftOut,
  };
}

export interface ImportView {
  id: string;
  connectionId: string;
  uploadedBy: string;
  objectKey: string | null;
  sizeBytes: number;
  status: Status;
  projectsFound: ExportProject[] | null;
  projectsChosen: string[] | null;
  counts: ExportCounts | null;
  problems: ExportProblems | null;
  syncRunId: string | null;
  refusedReason: string | null;
  createdAt: Date;
  finishedAt: Date | null;
  updatedAt: Date;
}

function selectImports(trx: OrgTransaction) {
  return trx
    .selectFrom('export_imports')
    .select([
      'id',
      'connection_id as connectionId',
      'uploaded_by as uploadedBy',
      'object_key as objectKey',
      'size_bytes as sizeBytes',
      'status',
      'projects_found as projectsFound',
      'projects_chosen as projectsChosen',
      'counts',
      'problems',
      'sync_run_id as syncRunId',
      'refused_reason as refusedReason',
      'created_at as createdAt',
      'finished_at as finishedAt',
      'updated_at as updatedAt',
    ]);
}
const view = (r: Omit<ImportView, 'sizeBytes'> & { sizeBytes: string }): ImportView => ({
  ...r,
  sizeBytes: Number(r.sizeBytes),
});

/**
 * BR5.1: locks the connection row and the person, fails the person's own open rows older than
 * 2 hours, then counts what is open and inserts the new row as `scanning`.
 */
export async function createImport(
  trx: OrgTransaction,
  i: { connectionId: string; personId: string; sizeBytes: number; id?: string },
  now: Date,
): Promise<{ kind: 'created'; id: string } | { kind: 'cap' } | { kind: 'no-connection' }> {
  const connection = await trx
    .selectFrom('connections')
    .select('connection_id')
    .where('connection_id', '=', i.connectionId)
    .forUpdate()
    .executeTakeFirst();
  if (!connection) return { kind: 'no-connection' };
  await sql`SELECT pg_advisory_xact_lock(hashtext(${'export-import:' + i.personId}))`.execute(trx);
  await trx
    .updateTable('export_imports')
    .set({ status: 'failed', finished_at: now, updated_at: now })
    .where('uploaded_by', '=', i.personId)
    .where('status', 'in', OPEN)
    .where('updated_at', '<', new Date(now.getTime() - STALE_RUNNING_MS))
    .execute();
  const open = await trx
    .selectFrom('export_imports')
    .select([
      sql<number>`count(*) FILTER (WHERE connection_id = ${i.connectionId})::int`.as('connection'),
      sql<number>`count(*) FILTER (WHERE uploaded_by = ${i.personId})::int`.as('person'),
    ])
    .where('status', 'in', OPEN)
    .where((eb) =>
      eb.or([eb('connection_id', '=', i.connectionId), eb('uploaded_by', '=', i.personId)]),
    )
    .executeTakeFirstOrThrow();
  if (open.connection >= MAX_OPEN_PER_CONNECTION || open.person >= MAX_OPEN_PER_PERSON)
    return { kind: 'cap' };
  const row = await trx
    .insertInto('export_imports')
    .values({
      id: i.id ?? crypto.randomUUID(),
      organisation_id: currentOrganisation(),
      connection_id: i.connectionId,
      uploaded_by: i.personId,
      size_bytes: i.sizeBytes,
      created_at: now,
      updated_at: now,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return { kind: 'created', id: row.id };
}

export interface MoveFields {
  projectsFound?: ExportProject[];
  projectsChosen?: string[];
  counts?: ExportCounts;
  problems?: readonly ExportProblem[];
  moreProblems?: number;
  syncRunId?: string;
  refusedReason?: string;
  objectKey?: string | null;
  sizeBytes?: number;
}

/**
 * Moves the row to `to` only from a status in `from` with an allowed edge to `to`; a terminal
 * move sets `finished_at`. False when nothing moved (a terminal row never changes).
 */
export async function moveStatus(
  trx: OrgTransaction,
  id: string,
  from: readonly Status[],
  to: Status,
  f: MoveFields = {},
  now: Date = new Date(),
): Promise<boolean> {
  const allowed = from.filter((s) => EDGES[s].includes(to));
  if (allowed.length === 0) return false;
  const row = await trx
    .updateTable('export_imports')
    .set({
      status: to,
      updated_at: now,
      ...(TERMINAL.includes(to) ? { finished_at: now } : {}),
      ...(f.projectsFound ? { projects_found: JSON.stringify(f.projectsFound) } : {}),
      ...(f.projectsChosen ? { projects_chosen: JSON.stringify(f.projectsChosen) } : {}),
      ...(f.counts ? { counts: JSON.stringify(f.counts) } : {}),
      ...(f.problems ? { problems: JSON.stringify(keepProblems(f.problems, f.moreProblems)) } : {}),
      ...(f.syncRunId ? { sync_run_id: f.syncRunId } : {}),
      ...(f.refusedReason ? { refused_reason: f.refusedReason.slice(0, 500) } : {}),
      ...(f.objectKey !== undefined ? { object_key: f.objectKey } : {}),
    })
    .where('id', '=', id)
    .where('status', 'in', allowed)
    .returning('id')
    .executeTakeFirst();
  return row !== undefined;
}

/** Sets the stored object and its true size once the upload stream has finished. */
export async function setObject(
  trx: OrgTransaction,
  id: string,
  objectKey: string,
  sizeBytes: number,
) {
  await trx
    .updateTable('export_imports')
    .set({ object_key: objectKey, size_bytes: sizeBytes })
    .where('id', '=', id)
    .execute();
}

/** Clears the stored object reference (the object itself is deleted by the caller). */
export async function clearObject(trx: OrgTransaction, id: string) {
  await trx.updateTable('export_imports').set({ object_key: null }).where('id', '=', id).execute();
}

export async function getImport(trx: OrgTransaction, id: string) {
  const r = await selectImports(trx).where('id', '=', id).executeTakeFirst();
  return r && view(r);
}

export async function listImports(trx: OrgTransaction, connectionId: string, limit = 20) {
  const rows = await selectImports(trx)
    .where('connection_id', '=', connectionId)
    .orderBy('created_at', 'desc')
    .limit(limit)
    .execute();
  return rows.map(view);
}

/** BR5.4: running rows older than 2 hours and choosing rows older than 7 days. */
export async function staleImports(trx: OrgTransaction, now: Date) {
  const rows = await selectImports(trx)
    .where((eb) =>
      eb.or([
        eb.and([
          eb('status', 'in', ['scanning', 'importing']),
          eb('updated_at', '<', new Date(now.getTime() - STALE_RUNNING_MS)),
        ]),
        eb.and([
          eb('status', '=', 'choosing'),
          eb('updated_at', '<', new Date(now.getTime() - STALE_CHOOSING_MS)),
        ]),
      ]),
    )
    .execute();
  return rows.map(view);
}

/** Terminal rows still holding an object (clean-up's safety net). */
export async function finishedWithObject(trx: OrgTransaction) {
  const rows = await selectImports(trx)
    .where('status', 'in', TERMINAL)
    .where('object_key', 'is not', null)
    .execute();
  return rows.map(view);
}

/** The objects open imports still need (the orphan clean-up keeps them). */
export async function openObjectKeys(trx: OrgTransaction) {
  const rows = await trx
    .selectFrom('export_imports')
    .select('object_key')
    .where('status', 'in', OPEN)
    .where('object_key', 'is not', null)
    .execute();
  return rows.flatMap((r) => (r.object_key ? [r.object_key] : []));
}

/** BR6.4: the export run an import commits through. */
export async function linkRun(trx: OrgTransaction, id: string, syncRunId: string) {
  await trx
    .updateTable('export_imports')
    .set({ sync_run_id: syncRunId })
    .where('id', '=', id)
    .execute();
}

export async function importOfRun(trx: OrgTransaction, syncRunId: string) {
  const r = await selectImports(trx).where('sync_run_id', '=', syncRunId).executeTakeFirst();
  return r && view(r);
}
