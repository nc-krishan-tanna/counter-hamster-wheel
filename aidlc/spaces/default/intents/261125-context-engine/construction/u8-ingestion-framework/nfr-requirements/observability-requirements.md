# Observability Requirements — U8 ingestion framework

Every U8 metric is exported on the existing `/metrics` endpoints (C8, prom-client). Labels are kind, health, trigger, outcome and error code only, never an organisation name, title, scope label or content (NFR6). Answers are in `nfr-requirements-questions.md` (summary confirmed); rules are in `../functional-design/rules.md`.

| ID | Requirement | Measure |
|---|---|---|
| NFR13.1 | Sync status per connection is measurable | Gauge `ingestion_connections{kind, health}` (count per health state) and gauge `ingestion_connection_failed_seconds{kind}` (the longest current failure); updated by `api` when health changes and on each scrape (NFR13) |
| NFR13.2 | Sync work is measurable | Counter `ingestion_syncs_total{kind, trigger, outcome}`; histogram `ingestion_sync_duration_seconds{kind}`; counters `ingestion_documents_changed_total{kind}`, `ingestion_documents_skipped_total{kind, code}` and `ingestion_content_changed_published_total{kind}` |
| NFR13.3 | U8's share of NFR1 is visible | Histogram `ingestion_push_to_job_seconds{kind}` (push received to sync queued) and `ingestion_save_to_job_seconds{kind}` (the source's save time to the `content.changed` job being queued). For trend and for U9 and U20, with no pass or fail target in U8 (Q5) |
| NFR13.4 | Push is measurable | Counters `ingestion_push_received_total{kind}` and `ingestion_push_rejected_total{kind, reason}` (bad signature, rate-limited, too large); gauge `ingestion_push_active{kind}` |
| NFR13.5 | Uploads are measurable | Counter `ingestion_uploads_total{outcome}` (active, unreadable by reason, refused by reason); histogram `ingestion_extraction_duration_seconds{mediaType}` |
| NFR13.6 | Storage is measurable | Gauges `ingestion_object_bytes` and `ingestion_documents` (install totals); counter `ingestion_objects_deleted_total{job}`; counter `ingestion_storage_errors_total{operation}` |
| NFR13.7 | Failures reach people | Admins are notified once on failure and once on recovery (BR4.3); the map banner after an hour (BR4.4); dead letters of U8 job types join the existing dead-letter alert (C3). Operators get an alert rule when `ingestion_storage_errors_total` rises for 5 minutes |
| NFR13.8 | Logs are structured and content-free | One log line per sync start and end, push accepted or rejected, upload outcome and removal job, with ids, kind, codes, counts and durations only (BR7.2) |
| NFR13.9 | Health check unchanged | `/healthz` and readiness stay as they are: the object store and connections are not part of readiness (C8, NFR10.1); the worker's readiness still checks the job queue only |

## Sources

- `nfr-requirements-questions.md` Q5.
- `../functional-design/rules.md` BR4.3, BR4.4, BR7.2, BR7.3.
- `inception/requirements-analysis/requirements.md` NFR13.
- `inception/contract-design/contract-summary.md` C3 alert policy, C8.
