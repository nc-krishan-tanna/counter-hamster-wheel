# Observability Design — u9-extraction

Upstream: `../nfr-requirements/observability-requirements.md` (NFR13.1 to NFR13.10), `../nfr-requirements/performance-requirements.md` (definitions).

## Data sources

- **End-to-end start:** `ExtractionRun.changedAt`, copied from the job payload's `changedAt` (U8 sets it from the source's own timestamp).
- **Push or scheduled:** `content.changed` gains `trigger` (U8's sync trigger for the run that stored the version: `push`, `scheduled`, `sync-now`, `continuation`); stored on the run. `push` counts as pushed; every other value as scheduled. First-sync content is on `content.backfill` and is `backfill`.
- **Direct or deferred:** `ExtractionRun.everDeferred` (reliability-design.md).
- **In-unit start:** the job's `createdAt` for the first job of the run, stored on the run as `queuedAt`.

## Where metrics are recorded

Outcomes are written through `api`'s internal routes, so `api` records the outcome and latency metrics when `batches` and `finish` commit (one place, no double counting across worker copies). The worker records only model-call metrics, beside its existing ones in `worker/src/metrics.ts` (prom-client).

| Metric | Kind | Labels | Recorded in |
|---|---|---|---|
| `extraction_end_to_end_seconds` | histogram (buckets 15, 30, 60, 90, 120, 180, 240, 300, 600, 1800, 3600) | outcome, `everyday`/`backfill`, `direct`/`deferred`, `push`/`scheduled` | api |
| `extraction_in_unit_seconds` | histogram (5, 10, 20, 30, 60, 90, 120, 300) | outcome, `everyday`/`backfill`, `direct`/`deferred` | api |
| `extraction_slo_end_to_end_seconds` | histogram, same buckets, **no labels**: observed only for everyday, direct, pushed outcomes | — | api |
| `extraction_slo_in_unit_seconds` | histogram, same buckets as in-unit, **no labels**: observed only for everyday, direct outcomes | — | api |
| `extraction_runs_started_total` | counter | queue | api (at `claim` of a run's first batch) |
| `extraction_runs_deferred_total` | counter | reason (unavailable, busy, lease, cap) | api (first deferral of a run only) |
| `extraction_statements_total` | counter | confidence, outcome | api |
| `extraction_runs_total` | counter | end state | api |
| `extraction_waiting_runs`, `extraction_oldest_waiting_seconds` | gauge, set by the hourly check | reason | api |
| `extraction_stuck_recovered_total` | counter | — | api (backlog check) |
| `extraction_model_calls_total` | counter | call (extract, search-terms, compare), result | worker |
| `extraction_passages_read_total` | counter | — | api (at reservation) |

No organisation label (privacy and cardinality); per-organisation figures come from the database for the Settings view.

The `push`/`scheduled` split answers NFR review 2 Minor 3: U8's scheduled detection can exceed 3 minutes in the worst case, so the 5-minute target is asserted for pushed connections (AC1.6.1's Slack case) and reported for scheduled ones, with U8's check interval as the known lever.

## Alerts

`api`'s alert sampler (`api/src/alerts.ts`) keeps 15 minutes of samples and reads a fixed list of unlabelled histograms and counters. U9 adds the two unlabelled SLO histograms to its `HISTOGRAMS` list and the started, deferred, failed and stuck-recovered counters to its counters, so no label filtering is needed. Alert windows are 15 minutes; the 7-day SLOs are computed by whoever scrapes `/metrics` (U20 adds Prometheus).

| Alert | Condition over 15 minutes | Severity |
|---|---|---|
| `extraction-slow` | p95 of `extraction_slo_end_to_end_seconds` above 300 s, with at least 20 observations | warning |
| `extraction-in-unit-slow` | p95 of `extraction_slo_in_unit_seconds` above 90 s, at least 20 observations | warning |
| `extraction-deferring` | increase of `extraction_runs_deferred_total` above 5% of the increase of `extraction_runs_started_total`, at least 20 started | warning |
| `extraction-failing` | increase of `extraction_runs_total{end="failed"}` above 5 (the sampler reads this one series by name) | critical |
| `extraction-stuck` | increase of `extraction_stuck_recovered_total` above 0; clears 15 minutes after the last recovery | warning |

## Logs

One structured line per run state change through `logExtraction` (security-design SC9): `{ event: 'extraction.run', organisationId, runId, sourceDocumentId, from, to, reason, batchesDone, statementsFound }`; one per model call failure with call kind and reason code. The job id is the correlation id, carried as `jobId` on every line and passed to `api` in an `X-Request-Id` header so api's request logs join up.

## Admin view (NFR13.10)

Settings AI section (U19's screen) reads `GET /settings/ai/extraction-status`: waiting count by reason, oldest wait, backfill left, today's passages used and the cap.
