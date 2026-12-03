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
    proposalDecision: new Histogram({
      name: 'proposal_decision_seconds',
      help: 'Time from a proposal being raised to its decision, by outcome',
      labelNames: ['outcome'] as const,
      buckets: [60, 600, 3600, 4 * 3600, 24 * 3600, 3 * 24 * 3600, 7 * 24 * 3600],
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
