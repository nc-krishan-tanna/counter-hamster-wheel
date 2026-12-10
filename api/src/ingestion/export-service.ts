/**
 * U13 export imports (W4, W5; BR2.2, BR5.1, BR5.4, BR5.5, BR6.3; NFR5.36, NFR6.12): who may
 * see and choose, the status changes the worker reports, and the zip's deletion. The zip is
 * deleted whenever an import reaches `refused`, `done` or `failed` (one helper, also used by the
 * clean-up), so it is kept only while the import needs it.
 */
import type { ExportProject } from '@ce/db/schema';
import type { Principal } from '../access/principal.ts';
import { DETAILS, ProblemError } from '../domain/errors.ts';
import type { OrgTransaction } from '../db/with-organisation.ts';
import type { IngestionCore } from './core.ts';
import * as exportsRepo from './export-repo.ts';
import * as repo from './repo.ts';
import type { ExportTaskAnswer, ScanResultBody } from './wire.ts';

export const EXPORT_SCAN = 'export.scan';
export const EXPORT_IMPORT = 'export.import';
/** The fixed reasons U8 itself gives (functional design). */
export const EXPORT_REASONS = {
  notZip: 'not a zip',
  tooLarge: 'the file is larger than this connection accepts',
  uploadBroken: 'the upload did not finish',
  interrupted: 'the import was interrupted',
  notChosen: 'no projects were chosen within 7 days',
} as const;
/** BR2.2: at most this many projects are chosen at once. */
export const MAX_CHOSEN = 100;

type Status = exportsRepo.Status;
const OPEN: Status[] = ['scanning', 'choosing', 'importing'];

export interface ExportView {
  exportImportId: string;
  connectionId: string;
  status: Status;
  sizeBytes: number;
  projectsFound: ExportProject[] | null;
  projectsChosen: string[] | null;
  counts: exportsRepo.ImportView['counts'];
  problems: exportsRepo.ImportView['problems'];
  refusedReason: string | null;
  createdAt: Date;
  finishedAt: Date | null;
}

/** Never the object key or a person's id: what the report shows (BR5.5). */
const viewOf = (r: exportsRepo.ImportView): ExportView => ({
  exportImportId: r.id,
  connectionId: r.connectionId,
  status: r.status,
  sizeBytes: r.sizeBytes,
  projectsFound: r.projectsFound,
  projectsChosen: r.projectsChosen,
  counts: r.counts,
  problems: r.problems,
  refusedReason: r.refusedReason,
  createdAt: r.createdAt,
  finishedAt: r.finishedAt,
});

/** BR5.5: the uploader or an Admin; anyone else gets the same 404 as for a missing id. */
const mayRead = (p: Principal, r: exportsRepo.ImportView) =>
  p.role === 'Admin' || r.uploadedBy === p.id;
/** BR2.2: choosing also needs the uploader to be a Contributor or above still. */
const mayChoose = (p: Principal, r: exportsRepo.ImportView) =>
  p.role === 'Admin' || (r.uploadedBy === p.id && p.role !== 'Reader');

export function createExportService(c: IngestionCore) {
  /** The kind's `exportImport`, when its connections take export files. */
  const exportImportOf = (kindId: string) => c.connector(kindId)?.manifest.exportImport;

  async function deleteZip(organisationId: string, objectKey: string | null) {
    if (!objectKey) return;
    await c.store
      .forOrganisation(organisationId)
      .delete(objectKey)
      .catch(() => c.log('storage.error', { organisationId, operation: 'delete' }));
  }

  /** A move to `refused`, `done` or `failed` inside `trx`; returns the zip to delete after it. */
  async function finishIn(
    trx: OrgTransaction,
    id: string,
    from: readonly Status[],
    to: 'refused' | 'done' | 'failed',
    fields: exportsRepo.MoveFields = {},
  ) {
    const row = await exportsRepo.getImport(trx, id);
    if (!row) return { moved: false, objectKey: null };
    const moved = await exportsRepo.moveStatus(
      trx,
      id,
      from,
      to,
      { ...fields, objectKey: null },
      c.now(),
    );
    return { moved, objectKey: moved ? row.objectKey : null };
  }

  async function finish(
    organisationId: string,
    id: string,
    from: readonly Status[],
    to: 'refused' | 'done' | 'failed',
    fields: exportsRepo.MoveFields = {},
  ) {
    const r = await c.inOrg(organisationId, (trx) => finishIn(trx, id, from, to, fields));
    await deleteZip(organisationId, r.objectKey);
    return r.moved;
  }

  async function readable(p: Principal, id: string, trx: OrgTransaction) {
    const row = await exportsRepo.getImport(trx, id);
    if (!row || !mayRead(p, row)) throw new ProblemError('not-found');
    return row;
  }

  return {
    exportImportOf,
    deleteZip,
    finishIn,
    finish,

    /** BR5.1: checks the connection, then creates the row (or answers the existing one). */
    async begin(p: Principal, connectionId: string, id: string) {
      return c.inOrg(p.organisationId, async (trx) => {
        const existing = await exportsRepo.getImport(trx, id);
        if (existing) return { existing: { exportImportId: id, status: existing.status } };
        const conn = await repo.getConnection(trx, connectionId);
        if (!conn || conn.state === 'removed') throw new ProblemError('not-found');
        const accepts = exportImportOf(conn.kindId);
        if (conn.state !== 'active' || !accepts) throw new ProblemError('connection-conflict');
        const created = await exportsRepo.createImport(
          trx,
          { connectionId, personId: p.id, sizeBytes: 1, id },
          c.now(),
        );
        if (created.kind === 'cap')
          throw new ProblemError('connection-conflict', [], DETAILS.exportOpen);
        if (created.kind === 'no-connection') throw new ProblemError('not-found');
        return { maxBytes: accepts.maxBytes };
      });
    },

    /** The zip is stored: its key and size, and `export.scan`, in one transaction. */
    async stored(organisationId: string, id: string, objectKey: string, sizeBytes: number) {
      await c.inOrg(organisationId, async (trx) => {
        await exportsRepo.setObject(trx, id, objectKey, sizeBytes);
        await c.queue.enqueue(trx, EXPORT_SCAN, { exportImportId: id });
      });
    },

    async get(p: Principal, id: string) {
      return viewOf(await c.inOrg(p.organisationId, (trx) => readable(p, id, trx)));
    },

    async list(p: Principal, connectionId: string) {
      const rows = await c.inOrg(p.organisationId, (trx) =>
        exportsRepo.listImports(trx, connectionId),
      );
      return { imports: rows.filter((r) => mayRead(p, r)).map(viewOf) };
    },

    /** BR2.2, BR6.3: the chosen projects join the connection's scopes; `export.import` queued. */
    async choose(p: Principal, id: string, scopeIds: string[]) {
      return c.inOrg(p.organisationId, async (trx) => {
        const row = await readable(p, id, trx);
        if (!mayChoose(p, row)) throw new ProblemError('not-found');
        if (row.status !== 'choosing') throw new ProblemError('conflict');
        const found = new Map((row.projectsFound ?? []).map((f) => [f.scopeId, f]));
        const unknown = scopeIds.filter((s) => !found.has(s));
        if (unknown.length > 0 || new Set(scopeIds).size !== scopeIds.length)
          throw new ProblemError('validation-failed', [
            { field: 'scopeIds', message: 'Choose projects this export holds, each once.' },
          ]);
        const conn = await repo.getConnection(trx, row.connectionId);
        if (!conn || conn.state !== 'active') throw new ProblemError('connection-conflict');
        const added = scopeIds
          .filter((s) => !conn.scopes.some((b) => b.scopeId === s))
          .map((s) => ({
            scopeId: s,
            kind: 'project' as const,
            label: found.get(s)?.label ?? s,
          }));
        if (added.length > 0)
          await repo.updateConnection(trx, conn.connectionId, {
            scopes: [...conn.scopes, ...added],
          });
        await exportsRepo.moveStatus(
          trx,
          id,
          ['choosing'],
          'importing',
          { projectsChosen: scopeIds },
          c.now(),
        );
        await c.queue.enqueue(trx, EXPORT_IMPORT, { exportImportId: id });
        return viewOf({
          ...row,
          status: 'importing',
          projectsChosen: scopeIds,
          updatedAt: c.now(),
        });
      });
    },

    /** The worker's lookup: what a scan or import job needs, or skip. */
    async task(organisationId: string, id: string): Promise<ExportTaskAnswer> {
      return c.inOrg(organisationId, async (trx) => {
        const row = await exportsRepo.getImport(trx, id);
        if (!row) throw new ProblemError('not-found');
        if (!OPEN.includes(row.status) || !row.objectKey)
          return { action: 'skip', reason: row.status };
        const conn = await repo.getConnection(trx, row.connectionId);
        if (!conn) return { action: 'skip', reason: 'removed' };
        return {
          action: 'run',
          status: row.status as 'scanning' | 'choosing' | 'importing',
          connectionId: row.connectionId,
          kindId: conn.kindId,
          objectKey: row.objectKey,
          sizeBytes: row.sizeBytes,
          projectsChosen: row.projectsChosen ?? [],
        };
      });
    },

    async scanResult(organisationId: string, id: string, body: ScanResultBody) {
      if (body.outcome === 'refused')
        return {
          moved: await finish(organisationId, id, ['scanning'], 'refused', {
            refusedReason: body.reason,
          }),
        };
      const moved = await c.inOrg(organisationId, (trx) =>
        exportsRepo.moveStatus(
          trx,
          id,
          ['scanning'],
          'choosing',
          { projectsFound: body.projects },
          c.now(),
        ),
      );
      return { moved };
    },

    async fail(organisationId: string, id: string, reason: string) {
      return { moved: await finish(organisationId, id, OPEN, 'failed', { refusedReason: reason }) };
    },

    /** BR5.4: stale and expired imports fail; a finished import's leftover zip goes. */
    async cleanUp(organisationId: string) {
      const now = c.now();
      const { stale, leftovers } = await c.inOrg(organisationId, async (trx) => ({
        stale: await exportsRepo.staleImports(trx, now),
        leftovers: await exportsRepo.finishedWithObject(trx),
      }));
      for (const s of stale)
        await finish(organisationId, s.id, [s.status], 'failed', {
          refusedReason:
            s.status === 'choosing' ? EXPORT_REASONS.notChosen : EXPORT_REASONS.interrupted,
        });
      for (const l of leftovers) {
        await deleteZip(organisationId, l.objectKey);
        await c.inOrg(organisationId, (trx) => exportsRepo.clearObject(trx, l.id));
      }
    },

    openObjectKeys: (trx: OrgTransaction) => exportsRepo.openObjectKeys(trx),
  };
}

export type ExportService = ReturnType<typeof createExportService>;
