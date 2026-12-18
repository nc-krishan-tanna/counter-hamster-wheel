/**
 * Alert evaluation (monitoring design, Alerts): a 1-minute sampler keeps the last 15 minutes of
 * the api's own counters, and the private `/alerts` route reports one line per alert:
 * `<name> <severity> <firing|ok> <value>`. Counters reset on restart, so windows start empty.
 * shortcut: windows live in one api's memory; move to a Prometheus scraper with a second api copy (U20).
 */
import { FRESHNESS_OVERDUE, INGESTION_ALERT_METRICS, type ApiMetrics } from './metrics.ts';

interface HistogramSample {
  /** Cumulative histogram: bucket upper bound to count. */
  buckets: Map<number, number>;
  count: number;
}

interface Sample {
  at: number;
  signinsTotal: number;
  signinsFailed: number;
  supportOpened: number;
  /** U8: storage errors (api's own and the worker's), open breakers, rejected pushes. */
  storageErrors: number;
  breakersOpen: number;
  pushRejected: number;
  /** U12 (NFR13.12): push changes dropped past the cap, plus known kinds' rate-limited pushes. */
  pushLost: number;
  /** U9: runs started, first deferrals, failed runs and stuck runs recovered. */
  extractionStarted: number;
  extractionDeferred: number;
  extractionFailed: number;
  extractionStuck: number;
  /** U15 (OD2): MCP tool calls over every tool and outcome, and those that ended `internal`. */
  mcpCalls: number;
  mcpInternal: number;
  /** U16 (OD3): what the chatbot reported, summed, and when it last did (unix ms; 0 for never). */
  chatQuestions: number;
  chatErrors: number;
  chatStepOneTotal: number;
  chatStepOneSlow: number;
  chatDeliveries: number;
  chatDeliveryFailures: number;
  chatLookupNotFound: number;
  chatReportAt: number;
  /** By histogram name: the access check (U2) and U3's timings. */
  histograms: Map<string, HistogramSample>;
}

/** U3 (observability design): p95 thresholds in seconds over 15 minutes, all P2. */
const KG_ALERTS: [name: string, histogram: string, threshold: number][] = [
  ['kg_search_slow', 'ce_kg_search_seconds', 0.8],
  ['kg_apply_slow', 'ce_kg_apply_seconds', 0.4],
  ['kg_map_slow', 'ce_kg_graph_page_seconds', 1.6],
];
/** U9 (monitoring design, Alerts): p95 thresholds in seconds over 15 minutes, at least 20, P2. */
const EXTRACTION_SLO_ALERTS: [name: string, histogram: string, threshold: number][] = [
  ['extraction_slow', 'extraction_slo_end_to_end_seconds', 300],
  ['extraction_in_unit_slow', 'extraction_slo_in_unit_seconds', 90],
];
const EXTRACTION_MIN_COUNT = 20;
/** U15 (OD2, NFR13.4): at least 20 MCP calls in 10 minutes, over 5% of them internal. */
const MCP_MIN_CALLS = 20;
const MCP_INTERNAL_RATIO = 0.05;
/** U16 (OD3): at least 10 questions or deliveries before a ratio counts. */
const CHAT_MIN_COUNT = 10;
const HISTOGRAMS = [
  'ce_access_check_seconds',
  ...KG_ALERTS.map(([, h]) => h),
  ...EXTRACTION_SLO_ALERTS.map(([, h]) => h),
];

const MINUTE = 60_000;
const KEEP_MINUTES = 15;

export function createAlerts(metrics: ApiMetrics, options: { now?: () => number } = {}) {
  const now = options.now ?? Date.now;
  const samples: Sample[] = [];

  async function take(): Promise<Sample> {
    const all = await metrics.registry.getMetricsAsJSON();
    const values = (name: string) => all.find((m) => m.name === name)?.values ?? [];
    const signins = values('ce_signin_total');
    const sum = (vs: { value: number }[]) => vs.reduce((s, v) => s + v.value, 0);
    // U15: the `_count` series of every tool and outcome, summed (not one series as below).
    const mcpCounts = (
      values('mcp_tool_duration_seconds') as {
        value: number;
        labels: { outcome?: string | number };
        metricName?: string;
      }[]
    ).filter((v) => v.metricName?.endsWith('_count'));
    const chat = (what: string) =>
      sum(
        values('chat_reported_total').filter((v) => (v.labels as { what?: string }).what === what),
      );
    const histograms = new Map<string, HistogramSample>();
    for (const name of HISTOGRAMS) {
      const buckets = new Map<number, number>();
      let count = 0;
      for (const v of values(name) as {
        value: number;
        labels: { le?: string | number };
        metricName?: string;
      }[]) {
        if (
          v.metricName?.endsWith('_bucket') &&
          v.labels.le !== undefined &&
          v.labels.le !== '+Inf'
        )
          buckets.set(Number(v.labels.le), v.value);
        if (v.metricName?.endsWith('_count')) count = v.value;
      }
      histograms.set(name, { buckets, count });
    }
    return {
      at: now(),
      signinsTotal: sum(signins),
      signinsFailed: sum(
        signins.filter((v) => v.labels.outcome === 'refused' || v.labels.outcome === 'locked'),
      ),
      supportOpened: sum(values('ce_support_sessions_opened_total')),
      storageErrors: sum(values(INGESTION_ALERT_METRICS.storageErrors)),
      breakersOpen: sum(values(INGESTION_ALERT_METRICS.breakerOpen)),
      pushRejected: sum(values(INGESTION_ALERT_METRICS.pushRejected)),
      pushLost:
        sum(values(INGESTION_ALERT_METRICS.pushChangesDropped)) +
        sum(
          values(INGESTION_ALERT_METRICS.pushRejected).filter(
            (v) => v.labels.reason === 'rate-limited' && v.labels.kind !== 'unknown',
          ),
        ),
      extractionStarted: sum(values('extraction_runs_started_total')),
      extractionDeferred: sum(values('extraction_runs_deferred_total')),
      extractionFailed: sum(
        values('extraction_runs_total').filter((v) => v.labels.end === 'failed'),
      ),
      extractionStuck: sum(values('extraction_stuck_recovered_total')),
      mcpCalls: sum(mcpCounts),
      mcpInternal: sum(mcpCounts.filter((v) => v.labels.outcome === 'internal')),
      chatQuestions: chat('questions'),
      chatErrors: chat('errors'),
      chatStepOneTotal: chat('step1_total'),
      chatStepOneSlow: chat('step1_slow'),
      chatDeliveries: chat('deliveries'),
      chatDeliveryFailures: chat('delivery_failures'),
      chatLookupNotFound: chat('lookup_not_found'),
      chatReportAt: (values('chat_last_report_timestamp_seconds')[0]?.value ?? 0) * 1000,
      histograms,
    };
  }

  /** Observations of one histogram over the window. */
  const observed = (w: { from: Sample; to: Sample }, name: string) =>
    (w.to.histograms.get(name)?.count ?? 0) - (w.from.histograms.get(name)?.count ?? 0);

  /** The sample at least `minutes` old (or the oldest kept), against the newest. */
  const window = (minutes: number) => {
    const latest = samples.at(-1);
    if (!latest) return undefined;
    const from =
      [...samples].reverse().find((s) => latest.at - s.at >= minutes * MINUTE) ?? samples[0];
    return from && { from, to: latest };
  };

  /** The p95 of one histogram over the window, as the bucket bound it falls in. */
  function p95(w: { from: Sample; to: Sample }, name = 'ce_access_check_seconds') {
    const to = w.to.histograms.get(name);
    const from = w.from.histograms.get(name);
    if (!to) return 0;
    const n = to.count - (from?.count ?? 0);
    if (n <= 0) return 0;
    for (const [le, c] of [...to.buckets].sort((a, b) => a[0] - b[0]))
      if (c - (from?.buckets.get(le) ?? 0) >= 0.95 * n) return le;
    return Infinity;
  }

  return {
    async sample() {
      samples.push(await take());
      while (samples.length > 0 && now() - (samples[0]?.at ?? 0) > KEEP_MINUTES * MINUTE)
        samples.shift();
    },
    async report(): Promise<string> {
      const lines: string[] = [];
      const line = (name: string, severity: string, firing: boolean, value: number) =>
        lines.push(`${name} ${severity} ${firing ? 'firing' : 'ok'} ${Number(value.toFixed(4))}`);
      const ten = window(10);
      const total = ten ? ten.to.signinsTotal - ten.from.signinsTotal : 0;
      const failed = ten ? ten.to.signinsFailed - ten.from.signinsFailed : 0;
      const ratio = total > 0 ? failed / total : 0;
      line('signin_failures_high', 'P2', ratio > 0.2, ratio);
      const fifteen = window(15);
      const slow = fifteen ? p95(fifteen) : 0;
      line('access_check_slow', 'P2', slow > 0.004, slow === Infinity ? 1 : slow);
      const opened = fifteen ? fifteen.to.supportOpened - fifteen.from.supportOpened : 0;
      line('support_session_opened', 'P3', opened > 0, opened);
      for (const [name, histogram, threshold] of KG_ALERTS) {
        const p = fifteen ? p95(fifteen, histogram) : 0;
        line(name, 'P2', p > threshold, p === Infinity ? 10 : p);
      }
      // U8 (monitoring design, Alerts).
      const five = window(5);
      const storage = five ? five.to.storageErrors - five.from.storageErrors : 0;
      line('ingestion_storage_errors', 'P2', storage > 0, storage);
      const openNow = samples.at(-1)?.breakersOpen ?? 0;
      const latest = samples.at(-1)?.at ?? 0;
      const lastFifteen = samples.filter((s) => latest - s.at <= 15 * MINUTE);
      const openFor15 =
        lastFifteen.length > 0 &&
        latest - (lastFifteen[0]?.at ?? latest) >= 15 * MINUTE &&
        lastFifteen.every((s) => s.breakersOpen > 0);
      line('ingestion_breaker_open', 'P2', openFor15, openNow);
      const rejected = five ? five.to.pushRejected - five.from.pushRejected : 0;
      line('ingestion_push_rejections', 'P3', rejected > 100, rejected);
      // U12 (R-01): a lost event is not recovered by a check, so any loss fires.
      const lost = five ? five.to.pushLost - five.from.pushLost : 0;
      line('ingestion_push_changes_lost', 'P3', lost > 0, lost);
      // U9 (monitoring design, Alerts).
      const rise = (
        k: 'extractionStarted' | 'extractionDeferred' | 'extractionFailed' | 'extractionStuck',
      ) => (fifteen ? fifteen.to[k] - fifteen.from[k] : 0);
      for (const [name, histogram, threshold] of EXTRACTION_SLO_ALERTS) {
        const enough =
          fifteen !== undefined && observed(fifteen, histogram) >= EXTRACTION_MIN_COUNT;
        const p = fifteen && enough ? p95(fifteen, histogram) : 0;
        line(name, 'P2', p > threshold, p === Infinity ? 3600 : p);
      }
      const started = rise('extractionStarted');
      const deferredRatio = started > 0 ? rise('extractionDeferred') / started : 0;
      line(
        'extraction_deferring',
        'P2',
        started >= EXTRACTION_MIN_COUNT && deferredRatio > 0.05,
        deferredRatio,
      );
      const failedRuns = rise('extractionFailed');
      line('extraction_failing', 'P2', failedRuns > 5, failedRuns);
      const stuck = rise('extractionStuck');
      line('extraction_stuck', 'P3', stuck > 0, stuck);
      // U15 (OD2): a burst of internal errors from MCP tools.
      const mcpCalls = ten ? ten.to.mcpCalls - ten.from.mcpCalls : 0;
      const mcpInternal = ten ? ten.to.mcpInternal - ten.from.mcpInternal : 0;
      const mcpRatio = mcpCalls > 0 ? mcpInternal / mcpCalls : 0;
      line(
        'mcp_errors',
        'P2',
        mcpCalls >= MCP_MIN_CALLS && mcpRatio > MCP_INTERNAL_RATIO,
        mcpRatio,
      );
      // U16 (OD3): ratios over the 15-minute window, with a floor so one failure is not an alarm.
      const ratio15 = (
        part: 'chatStepOneSlow' | 'chatErrors' | 'chatDeliveryFailures',
        whole: 'chatStepOneTotal' | 'chatQuestions' | 'chatDeliveries',
        limit: number,
      ): [boolean, number] => {
        const n = fifteen ? fifteen.to[whole] - fifteen.from[whole] : 0;
        const r = n >= CHAT_MIN_COUNT && fifteen ? (fifteen.to[part] - fifteen.from[part]) / n : 0;
        return [r > limit, r];
      };
      line('chat_step1_slow', 'P2', ...ratio15('chatStepOneSlow', 'chatStepOneTotal', 0.05));
      line(
        'chat_delivery_failing',
        'P2',
        ...ratio15('chatDeliveryFailures', 'chatDeliveries', 0.1),
      );
      line('chat_errors', 'P2', ...ratio15('chatErrors', 'chatQuestions', 0.1));
      const notFound = fifteen
        ? fifteen.to.chatLookupNotFound - fifteen.from.chatLookupNotFound
        : 0;
      line('chat_lookup_refusals', 'P3', notFound > 100, notFound);
      const reportAt = samples.at(-1)?.chatReportAt ?? 0;
      const silent = reportAt > 0 ? (now() - reportAt) / MINUTE : 0;
      line('chat_reports_missing', 'P2', reportAt > 0 && silent > 2, silent);
      // U7 (NFR13.2): read now, not sampled; with sys but no sample the read failed, so it fires.
      const overdue = metrics.registry.getSingleMetric(FRESHNESS_OVERDUE);
      if (overdue) {
        const value = (await overdue.get()).values[0]?.value;
        line('freshness_check_overdue', 'P2', value === undefined || value > 0, value ?? 0);
      }
      return `${lines.join('\n')}\n`;
    },
    /** Starts the 1-minute sampler; returns a stop function. */
    start() {
      void this.sample();
      const timer = setInterval(() => void this.sample(), MINUTE);
      timer.unref();
      return () => clearInterval(timer);
    },
  };
}

export type Alerts = ReturnType<typeof createAlerts>;
