# Monitoring Design — U7 notifications and freshness

How U7's observability design (`../nfr-design/observability-design.md`) runs on the existing monitoring: prom-client on `api`'s `/metrics`, U2's `/alerts` sampler read by the uptime workflow, and Docker's log rotation. No new monitoring service.

## Metrics & KPIs

In code every new U7 metric carries the project's `ce_` prefix (for example `ce_freshness_check_duration_seconds`); the design files name them without it.

| Metric | Source | Threshold | Why it matters |
|---|---|---|---|
| `freshness_check_overdue_organisations` | `api`, read from the database at scrape | above 0 | An organisation missed its daily check; owners are not being reminded (NFR13.2) |
| `freshness_check_duration_seconds` | `api` | trend only | Runs approaching the 50-second bound mean truncation and follow-ups |
| `freshness_reminders_total{result}` | `api` | trend only; `failed` above 0 is investigated from the logs | Reminder health |
| `notification_emails_capped_total` | `api` | trend only | People with more than 10 reminders a day: a sign of neglected ownership |
| `ce_email_jobs_total{kind="notification"}` | `worker` (U2) | covered by U2's dead-letter alert | Email delivery |
| `ce_kg_stale_items`, `ce_kg_unowned_items` | `api` (U3), now refreshed by each daily run | trend only | Accountability health per organisation |

## Alerts

| Alert | Condition | Severity | Routes to |
|---|---|---|---|
| Daily check overdue | `ce_freshness_check_overdue_organisations` above 0, added to U2's `/alerts` sampler as `freshness_check_overdue` (Q2). When `sys` exists but the gauge has no sample (the database read failed), the line reports `firing`, not `ok`, so a broken read is never silent. An organisation counts only 26 hours after it was created, and the count starts only 26 hours after U7's migration ran, so the first deploy cannot raise a false alert before the first 06:00 run | P2 | Tech leads' channel (failed uptime run); runbook: check the `freshness.daily-check` dead-letter queue and `api` logs for the organisation, then let the next 10-minute tick start it |
| Email dead letters | U2's existing alert, now also counting `notification`. After a rollback it is expected to fire for queued `notification` emails; the tech lead who rolled back retries them from U2's dead-letter screen once U7 is redeployed | as in U2 | as in U2 |

## SLIs / SLOs

| SLI | SLO target | Measurement window |
|---|---|---|
| Organisations whose daily check completed within 26 hours | 99% of organisation-days | 30 days rolling |

## Logs & Tracing

Ids, counts and error codes only (NFR6.1, NFR13.4): one line per failed item or email, one summary line per run. Tracing stays deferred, as in U1 to U5.

## Sources
- `../nfr-design/observability-design.md`, `../nfr-requirements/observability-requirements.md`.
- `../../u2-identity-admin/infrastructure-design/monitoring-design.md` (the `/alerts` mechanism).
- `infrastructure-design-questions.md` Q2.
