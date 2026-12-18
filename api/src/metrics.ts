/**
 * Prometheus metrics of the api (observability design). Labels hold route templates, tool names
 * and outcomes only: never ids, content or the organisation.
 */
import { Counter, Gauge, Histogram, Registry, collectDefaultMetrics } from 'prom-client';
import type { Db } from './db/pool.ts';
import { freshnessOverdueOrganisations } from './tenancy/index.ts';

export const FRESHNESS_OVERDUE = 'ce_freshness_check_overdue_organisations';

/**
 * U7 (NFR13.2): read at scrape time through the system role. On a read error it logs the code
 * and reports no sample, so the alert fires on the missing series rather than reading 0.
 */
function overdueGauge(registry: Registry, sys: Db, log: (line: Record<string, unknown>) => void) {
  return new Gauge({
    name: FRESHNESS_OVERDUE,
    help: 'Active organisations whose daily freshness check is overdue (over 26 hours)',
    registers: [registry],
    async collect() {
      try {
        this.set(await freshnessOverdueOrganisations(sys));
      } catch (error) {
        // shortcut: prom-client has no public "no sample" for a label-less gauge; revisit on upgrade.
        (this as unknown as { hashMap: object }).hashMap = {};
        log({
          msg: 'freshness overdue read failed',
          errCode: (error as { code?: string }).code ?? 'unknown',
        });
      }
    },
  });
}

/** Seconds; lets later units read p95 against NFR2's 5 seconds (performance design). */
const BUCKETS = [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];

export function createApiMetrics(
  options: { sys?: Db; log?: (line: Record<string, unknown>) => void } = {},
) {
  const registry = new Registry();
  collectDefaultMetrics({ register: registry });
  // Only an install has the system role (not U1's plain start).
  if (options.sys) overdueGauge(registry, options.sys, options.log ?? (() => undefined));
  return {
    registry,
    httpRequests: new Counter({
      name: 'http_requests_total',
      help: 'HTTP requests by method, route template and status',
      labelNames: ['method', 'route', 'status'] as const,
      registers: [registry],
    }),
    httpDuration: new Histogram({
      name: 'http_request_duration_seconds',
      help: 'HTTP request duration by method, route template and status',
      labelNames: ['method', 'route', 'status'] as const,
      buckets: BUCKETS,
      registers: [registry],
    }),
    mcpToolDuration: new Histogram({
      name: 'mcp_tool_duration_seconds',
      help: 'MCP tool call duration by tool and outcome',
      labelNames: ['tool', 'outcome'] as const,
      buckets: BUCKETS,
      registers: [registry],
    }),
    // U15 (OD1, NFR13.3): refusals at the /mcp gate after the access pipeline.
    mcpRefused: new Counter({
      name: 'mcp_refused_total',
      help: 'Requests refused at /mcp: not a service account, or not an agent account',
      labelNames: ['reason'] as const,
      registers: [registry],
    }),
    // U16 (OD2): the chatbot's report, added up here so the alert checker reads it like any counter.
    chatReported: new Counter({
      name: 'chat_reported_total',
      help: 'Numbers the chatbot reported, by what they count',
      labelNames: ['what'] as const,
      registers: [registry],
    }),
    chatLastReport: new Gauge({
      name: 'chat_last_report_timestamp_seconds',
      help: 'When the chatbot last reported (unix seconds)',
      registers: [registry],
    }),
    proposalDecision: new Histogram({
      name: 'proposal_decision_seconds',
      help: 'Time from a proposal being raised to its decision, by outcome',
      labelNames: ['outcome'] as const,
      buckets: [60, 600, 3600, 4 * 3600, 24 * 3600, 3 * 24 * 3600, 7 * 24 * 3600],
      registers: [registry],
    }),
    // U6 (observability design NFR13.x). Labels: origin and outcome only.
    proposalRaised: new Counter({
      name: 'ce_proposal_raised_total',
      help: 'Proposals raised, by origin',
      labelNames: ['origin'] as const,
      registers: [registry],
    }),
    proposalDecided: new Counter({
      name: 'ce_proposal_decided_total',
      help: 'Decisions and other proposal actions, by outcome',
      labelNames: ['outcome'] as const,
      registers: [registry],
    }),
    proposalReassess: new Counter({
      name: 'ce_proposal_reassess_total',
      help: 'Assessment jobs, by result (stored, dropped, deferred, unavailable)',
      labelNames: ['result'] as const,
      registers: [registry],
    }),
    reroute: new Counter({
      name: 'ce_reroute_total',
      help: 'Waiting proposals whose parties were worked out again after an owner left',
      registers: [registry],
    }),
    reassessRequest: new Counter({
      name: 'ce_reassess_request_total',
      help: 'Re-assess requests raised by the support loop',
      registers: [registry],
    }),
    // U2 (observability design, Metrics). Labels: methods, outcomes, limits, organisation ids.
    signins: new Counter({
      name: 'ce_signin_total',
      help: 'Sign-ins by method and outcome',
      labelNames: ['method', 'outcome'] as const,
      registers: [registry],
    }),
    rateLimited: new Counter({
      name: 'ce_rate_limited_total',
      help: 'Requests refused by a rate limit, by limit',
      labelNames: ['limit'] as const,
      registers: [registry],
    }),
    suspendedRefusals: new Counter({
      name: 'ce_suspended_refusals_total',
      help: 'Requests refused because the organisation is suspended',
      labelNames: ['organisation_id'] as const,
      registers: [registry],
    }),
    accessCheck: new Histogram({
      name: 'ce_access_check_seconds',
      help: 'Per-request organisation, identity and role check duration',
      buckets: [0.001, 0.002, 0.003, 0.004, 0.005, 0.01, 0.025, 0.05, 0.1],
      registers: [registry],
    }),
    passwordSignin: new Histogram({
      name: 'ce_password_signin_seconds',
      help: 'Password sign-in duration by outcome',
      labelNames: ['outcome'] as const,
      buckets: [0.1, 0.25, 0.3, 0.5, 0.8, 1, 2, 5],
      registers: [registry],
    }),
    supportSessionsOpened: new Counter({
      name: 'ce_support_sessions_opened_total',
      help: 'Support sessions opened, by organisation',
      labelNames: ['organisation_id'] as const,
      registers: [registry],
    }),
    supportReads: new Counter({
      name: 'ce_support_reads_total',
      help: 'Support reads, by organisation',
      labelNames: ['organisation_id'] as const,
      registers: [registry],
    }),
    statusChanges: new Counter({
      name: 'ce_organisation_status_changes_total',
      help: 'Organisation suspensions and reactivations, by new status',
      labelNames: ['to_status'] as const,
      registers: [registry],
    }),
    // U3 (observability design). Buckets sit on the alert thresholds (0.4, 0.8, 1.6 s).
    kgApply: kgHistogram('ce_kg_apply_seconds', 'Applying an approved change', registry),
    kgSearch: kgHistogram('ce_kg_search_seconds', 'Knowledge search', registry),
    kgItemRead: kgHistogram('ce_kg_item_read_seconds', 'Item read', registry),
    kgGraphPage: kgHistogram('ce_kg_graph_page_seconds', 'One page of the map', registry),
    kgOutOfDate: new Counter({
      name: 'ce_kg_out_of_date_total',
      help: 'Approved changes refused because their base version moved',
      registers: [registry],
    }),
    kgArchived: new Counter({
      name: 'ce_kg_archived_total',
      help: 'Items archived',
      registers: [registry],
    }),
    kgOwnerRemoved: new Counter({
      name: 'ce_kg_owner_removed_total',
      help: 'Owners removed from items because they were deactivated',
      registers: [registry],
    }),
    kgUnowned: new Gauge({
      name: 'ce_kg_unowned_items',
      help: 'Unowned items, by organisation (refreshed by the daily check)',
      labelNames: ['organisation_id'] as const,
      registers: [registry],
    }),
    kgStale: new Gauge({
      name: 'ce_kg_stale_items',
      help: 'Stale items, by organisation (refreshed by the daily check)',
      labelNames: ['organisation_id'] as const,
      registers: [registry],
    }),
  };
}

const KG_BUCKETS = [0.025, 0.05, 0.1, 0.2, 0.3, 0.4, 0.5, 0.8, 1, 1.6, 2, 5];

function kgHistogram(name: string, what: string, registry: Registry) {
  return new Histogram({
    name,
    help: `${what} duration in seconds`,
    buckets: KG_BUCKETS,
    registers: [registry],
  });
}

export type ApiMetrics = ReturnType<typeof createApiMetrics>;

/** U8: the metric names `alerts.ts` reads (monitoring design, Alerts). */
export const INGESTION_ALERT_METRICS = {
  storageErrors: 'ingestion_storage_errors_total',
  breakerOpen: 'ingestion_breaker_open',
  pushRejected: 'ingestion_push_rejected_total',
  pushChangesDropped: 'ingestion_push_changes_dropped_total',
} as const;

/** One kind and health's connections, as counts only (no organisation, no id). */
export interface ConnectionCounts {
  kind: string;
  health: string;
  count: number;
  /** Seconds since the longest-failing connection of this kind and health started failing. */
  failedSeconds: number;
  pushActive: number;
}

/**
 * U8's metrics on `api`'s registry (observability design). Labels: kind ids from the registry,
 * health, reasons, outcomes, operations and job types; never an organisation, title or id.
 * Connection counts are read at scrape (cached for a second, so one scrape reads once); the
 * breaker gauge counts a close when a kind it last saw open is no longer open.
 */
export function createIngestionApiMetrics(
  registry: Registry,
  reads: { connections(): Promise<ConnectionCounts[]>; openBreakers(): Promise<string[]> },
) {
  let cached: { at: number; value: Promise<ConnectionCounts[]> } | undefined;
  const counts = () => {
    if (!cached || Date.now() - cached.at > 1000)
      cached = { at: Date.now(), value: reads.connections() };
    return cached.value;
  };
  const transitions = new Counter({
    name: 'ingestion_breaker_transitions_total',
    help: 'Per-kind breaker opens and closes',
    labelNames: ['kind', 'to'] as const,
    registers: [registry],
  });
  let lastOpen = new Set<string>();
  new Gauge({
    name: 'ingestion_connections',
    help: 'Connections that are not removed, by kind and health',
    labelNames: ['kind', 'health'] as const,
    registers: [registry],
    async collect() {
      this.reset();
      for (const c of await counts()) this.set({ kind: c.kind, health: c.health }, c.count);
    },
  });
  new Gauge({
    name: 'ingestion_connection_failed_seconds',
    help: 'Seconds the longest-failing connection of each kind has been failing',
    labelNames: ['kind'] as const,
    registers: [registry],
    async collect() {
      this.reset();
      const longest = new Map<string, number>();
      for (const c of await counts())
        if (c.health === 'failed')
          longest.set(c.kind, Math.max(longest.get(c.kind) ?? 0, c.failedSeconds));
      for (const [kind, seconds] of longest) this.set({ kind }, seconds);
    },
  });
  new Gauge({
    name: 'ingestion_push_active',
    help: 'Connections whose push is active, by kind',
    labelNames: ['kind'] as const,
    registers: [registry],
    async collect() {
      this.reset();
      const byKind = new Map<string, number>();
      for (const c of await counts()) byKind.set(c.kind, (byKind.get(c.kind) ?? 0) + c.pushActive);
      for (const [kind, n] of byKind) this.set({ kind }, n);
    },
  });
  new Gauge({
    name: INGESTION_ALERT_METRICS.breakerOpen,
    help: 'Whether each kind of connection has its breaker open (1) or not (0)',
    labelNames: ['kind'] as const,
    registers: [registry],
    async collect() {
      const open = new Set(await reads.openBreakers());
      for (const kind of lastOpen)
        if (!open.has(kind)) {
          transitions.inc({ kind, to: 'closed' });
          this.set({ kind }, 0);
        }
      for (const kind of open) this.set({ kind }, 1);
      lastOpen = open;
    },
  });
  return {
    breakerOpened(kind: string) {
      transitions.inc({ kind, to: 'open' });
      lastOpen.add(kind);
    },
    pushReceived: new Counter({
      name: 'ingestion_push_received_total',
      help: 'Valid provider pushes, by kind',
      labelNames: ['kind'] as const,
      registers: [registry],
    }),
    pushRejected: new Counter({
      name: INGESTION_ALERT_METRICS.pushRejected,
      help: 'Rejected provider pushes, by kind and reason',
      labelNames: ['kind', 'reason'] as const,
      registers: [registry],
    }),
    pushChangesDropped: new Counter({
      name: INGESTION_ALERT_METRICS.pushChangesDropped,
      help: 'Pending push changes dropped past 1,000 per connection, by kind (U12 BR5.7)',
      labelNames: ['kind'] as const,
      registers: [registry],
    }),
    pushToJob: new Histogram({
      name: 'ingestion_push_to_job_seconds',
      help: 'Time from a push arriving to its sync job being queued',
      labelNames: ['kind'] as const,
      buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2],
      registers: [registry],
    }),
    uploads: new Counter({
      name: 'ingestion_uploads_total',
      help: 'Upload intake outcomes',
      labelNames: ['outcome'] as const,
      registers: [registry],
    }),
    objectsDeleted: new Counter({
      name: 'ingestion_objects_deleted_total',
      help: 'Objects deleted from the object store, by job',
      labelNames: ['job'] as const,
      registers: [registry],
    }),
    storageErrors: new Counter({
      name: INGESTION_ALERT_METRICS.storageErrors,
      help: 'Object-store calls that failed after retries, by operation (worker: reported by the worker)',
      labelNames: ['operation'] as const,
      registers: [registry],
    }),
    objectBytes: new Gauge({
      name: 'ingestion_object_bytes',
      help: 'Bytes of stored text and raw files (refreshed hourly)',
      registers: [registry],
    }),
    documents: new Gauge({
      name: 'ingestion_documents',
      help: 'Source documents held (refreshed hourly)',
      registers: [registry],
    }),
  };
}

export type IngestionApiMetrics = ReturnType<typeof createIngestionApiMetrics>;
