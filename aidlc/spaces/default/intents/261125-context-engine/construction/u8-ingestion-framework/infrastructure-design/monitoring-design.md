# Monitoring Design — U8 ingestion framework

Implements `../nfr-design/observability-design.md` on the existing setup: prom-client `/metrics` on `api` and `worker`, the private `/alerts` route in `api`, structured JSON logs to stdout collected by Docker's logging driver. Answers are in `infrastructure-design-questions.md` (summary confirmed).

## Metrics & KPIs

| Metric | Source | Threshold | Why it matters |
|---|---|---|---|
| `ingestion_connections{kind, health="failed"}` | `api` | Above 0 is shown to Admins in Settings, not an operator alert | Sync status per connection (NFR13) |
| `ingestion_connection_failed_seconds{kind}` | `api` | Over 3,600 drives the map banner (BR4.4) | Long failures need an Admin |
| `ingestion_breaker_open{kind}` | `api` | Above 0 for 15 minutes raises an alert | A whole provider is down |
| `ingestion_syncs_total{kind, trigger, outcome}` | `worker` | Trend only | Sync volume and failure rate |
| `ingestion_sync_duration_seconds{kind}` | `worker` | Trend; U20 sets targets | Capacity tuning |
| `ingestion_save_to_job_seconds{kind}`, `ingestion_push_to_job_seconds{kind}` | `worker`, `api` | Trend; NFR1 is judged end to end once U9 exists | U8's share of NFR1 |
| `ingestion_push_rejected_total{kind, reason}` | `api` | More than 100 in 5 minutes raises a P3 line | Push abuse |
| `ingestion_uploads_total{outcome}` | `api`, `worker` | Trend | Upload health |
| `ingestion_storage_errors_total{operation}` | `api`, `worker` | Any rise in 5 minutes raises an alert | Object store reachability |
| `ingestion_object_bytes`, `ingestion_documents` | `api` | Trend; hosted plan size checked monthly | Storage growth |
| Existing dead-letter count | `api` | Above 0 raises the existing alert | Failed removal or upload jobs |

## Alerts

| Alert | Condition | Severity | Routes to |
|---|---|---|---|
| `ingestion_storage_errors` | `ingestion_storage_errors_total` in `api` rose in the last 5 minutes | P2 | The existing `/alerts` route as a line `ingestion_storage_errors P2 firing`. The uptime workflow (`.github/workflows/uptime.yml`) reads it over SSH, and a P1 or P2 line fails that job, which notifies the tech leads |
| `ingestion_breaker_open` | Any kind's breaker open for 15 minutes or more | P2 | Same |
| `ingestion_push_rejections` | More than 100 rejected pushes in the last 5 minutes | P3 | Printed by the uptime job only; does not fail it |
| Dead letters (existing) | Any U8 job type dead-lettered | As the existing rule | Same |
| Connection failed (product notification) | Health changes to failed | Admin | The organisation's Admins, through U7 Notify (BR4.3); not an operator alert |

## SLIs / SLOs

| SLI | SLO target | Measurement window |
|---|---|---|
| Proposal latency (NFR1): source save to proposal | 95% within 5 minutes | Measured once U9 exists; U8 exports its share |
| Object store errors | No sustained errors; alert above | 5 minutes |
| Hosted deploy health (existing) | `/healthz` passes after every deploy | Each deploy |

U8 sets no SLO of its own (NFR requirements Q5).

## Logs & Tracing

- **Logs.** One JSON line per U8 event (sync started and finished, push accepted and rejected, upload accepted, refused and processed, removal batch, breaker opened and closed), written to stdout through the allow-list logger. They are collected by Docker's existing `json-file` logging settings (`x-logging` in `compose.yaml`). They carry ids, kind, codes, counts and durations only (NFR6.1).
- **Correlation.** Each line carries `syncRunId` or `sourceDocumentId` and the job id. `push.accepted` names the job it queued. No distributed tracing is added, because the project has none today.
- **Dashboards.** None shipped (observability design). The metric names allow an operator's own Grafana to chart: connections by health, syncs and failures per kind, push received against rejected, timing percentiles, uploads by outcome, and object bytes.

## Sources

- `../nfr-design/observability-design.md`; `../nfr-design/reliability-design.md` (breaker).
- `infrastructure-specification.md`.
- Existing setup: `api/src/alerts.ts`, `api/src/metrics.ts`, `worker/src/metrics.ts`, `.github/workflows/uptime.yml`, `compose.yaml`.
