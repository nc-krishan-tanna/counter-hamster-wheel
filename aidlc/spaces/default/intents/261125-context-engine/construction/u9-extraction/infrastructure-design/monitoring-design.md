# Monitoring Design — u9-extraction

Implements `../nfr-design/observability-design.md` on the existing monitoring: prom-client `/metrics` on `api` and `worker`, `api`'s alert sampler and private `/alerts` route (`api/src/alerts.ts`), the uptime workflow, structured logs to standard output.

## Metrics & KPIs

| Metric | Source | Threshold | Why it matters |
|---|---|---|---|
| `extraction_slo_end_to_end_seconds` | api | p95 at most 300 s | NFR1 for pushed connections |
| `extraction_slo_in_unit_seconds` | api | p95 at most 90 s | U9's own share (NFR1.2) |
| `extraction_end_to_end_seconds`, `extraction_in_unit_seconds` (labelled) | api | reported | break-down by outcome, backfill, deferred, push or scheduled |
| `extraction_runs_started_total`, `extraction_runs_deferred_total` | api | deferred at most 5% of started | the deferred exclusion cannot hide a slow service |
| `extraction_runs_total{end}` | api | `failed` at most 5 in 15 min | bad model replies |
| `extraction_stuck_recovered_total` | api | 0 | lost workers or exhausted retries |
| `extraction_waiting_runs`, `extraction_oldest_waiting_seconds` | api | oldest under 24 h (Admin notice past it) | model down or cap reached |
| `extraction_statements_total{confidence,outcome}` | api | reported | how much becomes a proposal |
| `extraction_model_calls_total{call,result}`, `extraction_passages_read_total` | worker, api | reported | cost and cap use |

## Alerts

Every alert is a line `<name> <P1|P2|P3> <firing|ok> <value>` from `api`'s `/alerts`, the format `api/src/alerts.ts` already writes. The uptime workflow fails, and so notifies the tech leads, on any line matching `^[a-z_]+ P[12] firing`; P3 lines are printed only. Names therefore use underscores. Every metric the alerts read is recorded in `api` (observability-design), so the sampler reads them from its own registry; the worker's model-call counters feed no alert.

| Alert | Condition | Severity | Routes to |
|---|---|---|---|
| `extraction_slow` | p95 of `extraction_slo_end_to_end_seconds` above 300 s over 15 min, at least 20 observations | P2 | uptime job failure, tech leads |
| `extraction_in_unit_slow` | p95 of `extraction_slo_in_unit_seconds` above 90 s over 15 min, at least 20 | P2 | same |
| `extraction_deferring` | deferred increase above 5% of started increase over 15 min, at least 20 started | P2 | same |
| `extraction_failing` | `failed` runs increase above 5 over 15 min | P2 | same |
| `extraction_stuck` | `extraction_stuck_recovered_total` increased over 15 min | P3 | printed in the uptime log; the run was already recovered |
| Admin notice (in product) | oldest waiting run over 24 h, or daily cap reached | — | the organisation's Admins, by U7's notifications, once a day |

A unit test runs the sampler with each condition true and checks each P2 line matches the uptime filter.

## SLIs / SLOs

| SLI | SLO target | Measurement window |
|---|---|---|
| End to end, everyday, direct, pushed: share under 300 s | 95% | rolling 7 days (from the scraped `/metrics`, U20); alerting on 15 minutes |
| In U9, everyday, direct: share under 90 s | 95% | rolling 7 days; alerting on 15 minutes |
| Runs deferred as a share of runs started | at most 5% | 15 minutes |

## Logs & Tracing

Structured JSON lines to standard output, collected by the container runtime as every service's today. U9 writes only through `logExtraction` (ids, codes, states, counts; no content). The job id is the correlation id: on every worker line as `jobId`, sent to `api` as `X-Request-Id`, which api already logs on each request. No distributed tracing system is added (none exists in the project).

Dashboard (with U20's Prometheus): one row for U9 with the two SLO histograms' p95, outcomes by kind, waiting and deferred runs by reason, model calls by result, passages read per day.
