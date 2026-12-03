# Observability Design — U7 notifications and freshness

Metrics are registered in `api`'s existing prom-client registry (`api/src/metrics.ts`), carry no organisation label and no content (NFR6.1).

| Metric | Type | Where it is set |
|---|---|---|
| `freshness_check_duration_seconds` | histogram | around each daily-check handler run (NFR13.1) |
| `freshness_reminders_total{result}` | counter, `reminded`, `no-recipient`, `failed` | per item in the run (NFR13.1) |
| `freshness_check_overdue_organisations` | gauge, `collect()` at scrape time | calls the system function `freshness_overdue_organisations()` through `sys`: active organisations created more than 26 h ago with no `freshness_runs` row where `complete` and `finished_at` within 26 h (NFR13.2). Registered only when `sys` exists (an install, not U1's plain start). On a read error it logs the error code and reports no sample, so Operation's alert also fires on an absent series |
| `notification_emails_capped_total` | counter | step 5, by the number held back (NFR13.3) |
| `ce_email_jobs_total{kind, result}` | U2's existing counter in the worker | gains `kind="notification"` (NFR13.3) |

- **Alert**: "overdue organisations above zero", wired in Operation with the other alerts (Q3 of NFR requirements). U3's per-organisation stale and unowned gauges are refreshed by the daily check at the end of each organisation's run (`refreshKnowledgeGraphGauges`), as U3's code expects.
- **Logs** (NFR13.4): one structured line per failed item or email, with `organisationId`, `itemId` or `notificationId`, `errCode`; one summary line per run with counts and `truncated`.
- **Health** (NFR13.5): no new container or probe; the existing `api` and `worker` health checks cover U7.

## Sources
- `../nfr-requirements/observability-requirements.md`.
- `inception/contract-design/contract-summary.md` C8.
