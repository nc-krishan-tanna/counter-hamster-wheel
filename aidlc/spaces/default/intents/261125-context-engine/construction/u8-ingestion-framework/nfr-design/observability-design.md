# Observability Design — U8 ingestion framework

Designs for `../nfr-requirements/observability-requirements.md` (NFR13.1 to NFR13.9). Each process exports the metrics for its own work on its existing `/metrics` endpoint (prom-client). Answers are in `nfr-design-questions.md` (summary confirmed).

## Where each metric is exported

| Metric | Exported by | Updated when |
|---|---|---|
| `ingestion_connections{kind, health}`, `ingestion_connection_failed_seconds{kind}` | `api` | On each scrape, from one grouped query under the system role that returns counts only |
| `ingestion_breaker_open{kind}`, `ingestion_breaker_transitions_total{kind, to}` | `api` | Breaker opens or closes |
| `ingestion_push_received_total{kind}`, `ingestion_push_rejected_total{kind, reason}`, `ingestion_push_to_job_seconds{kind}` | `api` | Push route |
| `ingestion_push_active{kind}` | `api` | On each scrape |
| `ingestion_uploads_total{outcome}` (intake refusals) | `api` | Upload route |
| `ingestion_objects_deleted_total{job}`, `ingestion_storage_errors_total{operation}` | `api` and `worker` (each for its own calls) | Object-store calls |
| `ingestion_object_bytes`, `ingestion_documents` | `api` | Hourly, from the daily-job tables; not on every scrape |
| `ingestion_syncs_total{kind, trigger, outcome}`, `ingestion_sync_duration_seconds{kind}` | `worker` | End of sync |
| `ingestion_documents_changed_total{kind}`, `ingestion_documents_skipped_total{kind, code}`, `ingestion_content_changed_published_total{kind}`, `ingestion_save_to_job_seconds{kind}` | `worker` | After each page commit succeeds |
| `ingestion_uploads_total{outcome}` (processing outcomes), `ingestion_extraction_duration_seconds{mediaType}` | `worker` | End of `upload.process` |

Labels come from fixed sets: kind ids from the registry, `health`, `trigger`, `outcome`, C4 error codes, unreadable reasons and media types from the allowed list. Their cardinality is bounded, and none is an organisation, title, scope or user.

## Logs

- **One line per event.** Events: `sync.started`, `sync.finished`, `push.accepted`, `push.rejected`, `upload.accepted`, `upload.refused`, `upload.processed`, `removal.batch`, `breaker.opened`, `breaker.closed`. Each is written through the allow-list logger (`security-design.md`).
- **Correlation.** Every line carries `syncRunId` or `sourceDocumentId` and the job id. The push route's `push.accepted` line carries the job id it queued, so a push can be followed to its sync.
- **Level.** Info for normal events, warn for passing failures and refusals, error for dead letters and storage errors.

## Alerts and who hears about failures

- **Admins.** Notified once on failure and once on recovery (BR4.3). The map banner shows after an hour (BR4.4).
- **Operators.** U8 adds two alerts to the private `/alerts` route in `api/src/alerts.ts`, which already reports one line per alert from `api`'s own counters:
  - `ingestion-storage-errors`: firing when `ingestion_storage_errors_total` in `api` rose in the last 5 minutes;
  - `ingestion-breaker-open`: firing while any kind's breaker is open.
  Dead letters of U8's job types are already covered by the existing dead-letter alert, which counts every job type (C3).

## Dashboards

The project ships no dashboard files today, so U8 adds none. The metrics above are named so an operator's own Prometheus or Grafana can chart connections by health, syncs and failures per kind, pushes, timings, uploads and object bytes.

## Health checks

`/healthz` and readiness are unchanged in both containers. Neither the object store nor any connection is part of readiness (C8, NFR10.1).

## Sources

- `../nfr-requirements/observability-requirements.md` NFR13.1 to NFR13.9.
- `security-design.md` (allow-list logger), `reliability-design.md` (breaker).
- `inception/contract-design/contract-summary.md` C3 alert policy, C8.
- Existing code: `api/src/metrics.ts`, `worker/src/metrics.ts`, `api/src/alerts.ts`.
