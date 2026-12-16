/**
 * Ingestion (U8): connections, syncing, uploads and source documents. Other modules import only
 * from this file (C7 lint rule): the route plugins, the internal routes, `createIngestion`, the
 * scheduler, the job handlers and `purgeRawContent`.
 */
import { BUILT_IN_KINDS } from '@ce/connectors/registry';
import type { Connector } from '@ce/connectors/contract';
import { withOrganisation } from '../db/with-organisation.ts';
import { createIngestionApiMetrics, type ConnectionCounts } from '../metrics.ts';
import { openBreakers } from './breaker.ts';
import { countingStore } from './object-store.ts';
import { connectionCounts } from './repo.ts';
import { inOrgOf, type IngestionCore, type IngestionDeps } from './core.ts';
import { applyRunResult } from './health.ts';
import { createIngestionLog } from './log.ts';
import { createPushService } from './push-service.ts';
import { createConnectionsService } from './connections-service.ts';
import { createContentJobs } from './content-jobs.ts';
import { createExportService } from './export-service.ts';
import { createPushIntake } from './push-intake.ts';
import { createSourceDocuments } from './source-documents.ts';
import { createUploadService } from './upload-service.ts';
import { createSyncService } from './sync-service.ts';

export type { IngestionDeps } from './core.ts';
export { purgeRawContent } from './content-jobs.ts';
export { createObjectStore } from './object-store.ts';
export {
  idParam,
  organisationOf,
  parseBody,
  registerIngestionInternalRoutes,
} from './internal-routes.ts';
export { registerIngestionRoutes } from './routes.ts';
export { startIngestionScheduler } from './scheduler.ts';

const NO_LONGER_INSTALLED = 'no longer installed';

export function createIngestion(deps: IngestionDeps) {
  const byKind = new Map<string, Connector>(
    deps.connectors.available.map((c) => [c.manifest.kindId, c]),
  );
  const now = deps.now ?? (() => new Date());
  const inOrg = inOrgOf(deps.db);
  const metrics = createIngestionApiMetrics(deps.registry, {
    async connections() {
      const all = [];
      for (const organisationId of await deps.organisations())
        all.push(...(await inOrg(organisationId, (trx) => connectionCounts(trx, now()))));
      // Summed across organisations: the labels never name one.
      const byKey = new Map<string, ConnectionCounts>();
      for (const c of all) {
        const key = `${c.kind}\u0000${c.health}`;
        const seen = byKey.get(key);
        byKey.set(
          key,
          seen
            ? {
                ...seen,
                count: seen.count + c.count,
                failedSeconds: Math.max(seen.failedSeconds, c.failedSeconds),
                pushActive: seen.pushActive + c.pushActive,
              }
            : c,
        );
      }
      return [...byKey.values()];
    },
    openBreakers: () => openBreakers(deps.db, now()),
  });
  const core: IngestionCore = {
    ...deps,
    store: countingStore(deps.store, (operation) => metrics.storageErrors.inc({ operation })),
    log: createIngestionLog(deps.log),
    metrics,
    now,
    connector: (kindId) => byKind.get(kindId),
    inOrg,
  };
  const sync = createSyncService(core);
  const push = createPushService(core);
  const uploads = createUploadService(core);
  const sources = createSourceDocuments(core);
  const exports = createExportService(core);
  const contentJobs = createContentJobs(core, push, exports);
  const connections = createConnectionsService(core, { push, sync });
  const pushIntake = createPushIntake(core, sync);

  /**
   * W1 (BR1.1, BR1.2): record each registry entry as available or refused with its reason; a kind
   * no longer in the registry becomes refused ("no longer installed"); the active connections of
   * a refused kind fail with `connector-unavailable` and their Admins are told. Never throws for a
   * refused kind: start-up goes on.
   */
  async function registerKinds() {
    const now = core.now();
    for (const c of deps.connectors.available) {
      const m = c.manifest;
      await deps.db
        .insertInto('connector_kinds')
        .values({
          kind_id: m.kindId,
          display_name: m.displayName,
          contract_version: m.contractVersion,
          status: 'available',
          refused_reason: null,
          scope_kinds: [...m.scopeKinds],
          credential_fields: JSON.stringify(m.credentialFields),
          push_mode: m.pushMode,
        })
        .onConflict((oc) =>
          oc.column('kind_id').doUpdateSet({
            display_name: m.displayName,
            contract_version: m.contractVersion,
            status: 'available',
            refused_reason: null,
            scope_kinds: [...m.scopeKinds],
            credential_fields: JSON.stringify(m.credentialFields),
            push_mode: m.pushMode,
          }),
        )
        .execute();
    }
    const refused = new Map(
      deps.connectors.refused.flatMap((r) => (r.kindId ? [[r.kindId, r.reason] as const] : [])),
    );
    for (const [kindId, reason] of refused)
      await deps.db
        .insertInto('connector_kinds')
        .values({
          kind_id: kindId,
          display_name: kindId,
          contract_version: 1,
          status: 'refused',
          refused_reason: reason,
          scope_kinds: [],
          credential_fields: '[]',
          push_mode: 'none',
        })
        .onConflict((oc) =>
          oc.column('kind_id').doUpdateSet({ status: 'refused', refused_reason: reason }),
        )
        .execute();
    const listed = new Set([...byKind.keys(), ...refused.keys(), ...BUILT_IN_KINDS]);
    const known = await deps.db
      .selectFrom('connector_kinds')
      .select(['kind_id', 'status', 'refused_reason'])
      .where('built_in', '=', false)
      .execute();
    for (const k of known.filter((k) => !listed.has(k.kind_id))) {
      await deps.db
        .updateTable('connector_kinds')
        .set({ status: 'refused', refused_reason: NO_LONGER_INSTALLED })
        .where('kind_id', '=', k.kind_id)
        .execute();
      refused.set(k.kind_id, NO_LONGER_INSTALLED);
    }
    if (refused.size === 0) return;
    for (const organisationId of await deps.organisations()) {
      await withOrganisation(deps.db, organisationId, async (trx) => {
        const hit = await trx
          .selectFrom('connections')
          .select(['connection_id', 'kind_id'])
          .where('state', '=', 'active')
          .where('kind_id', 'in', [...refused.keys()])
          .where((eb) =>
            eb.or([
              eb('failure_kind', 'is', null),
              eb('failure_kind', '<>', 'connector-unavailable'),
            ]),
          )
          .execute();
        for (const h of hit)
          await applyRunResult(trx, { notify: deps.notify, now }, h.connection_id, {
            ok: false,
            failureKind: 'connector-unavailable',
            code: 'connector-unavailable',
            message: refused.get(h.kind_id) ?? NO_LONGER_INSTALLED,
          });
      });
    }
  }

  return {
    core,
    sync,
    push,
    uploads,
    sources,
    connections,
    pushIntake,
    /** U13: export imports (routes, the worker's export routes, the clean-up). */
    exports,
    /** The four `source.*` handlers for api's job runner (W10). */
    contentJobs,
    registerKinds,
    requestSync: sync.requestSync,
  };
}

export type Ingestion = ReturnType<typeof createIngestion>;
