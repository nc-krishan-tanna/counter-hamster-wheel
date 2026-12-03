# Observability Requirements — U7 notifications and freshness

Answers are in `nfr-requirements-questions.md` (summary confirmed). Metrics carry no organisation label and no item content (NFR6.1), like U4's and U5's.

| ID | Requirement | Measure |
|---|---|---|
| NFR13.1 | The daily check is measured | `freshness_check_duration_seconds` (histogram) and `freshness_reminders_total{result}` with result `reminded`, `no-recipient` or `failed` |
| NFR13.2 | A missed daily check is noticed | Each run writes a FreshnessRun row (organisation, run date, finished time, complete or not) in the database. A run is "complete" when it worked through every stale item, including through its follow-ups; `complete` is set on the row of the attempt (first, follow-up or catch-up) that finished the work, and the gauge counts a run date as done when any of its rows is complete. The gauge `freshness_check_overdue_organisations` is read from the database at scrape time, under the system role: the number of active organisations created more than 26 hours ago with no complete run finished in the last 26 hours. It is the same across `api` copies and survives restarts. The alert condition is "above zero", like the dead-letter count; the alert rule itself is wired with the other alerts in Operation's observability setup (Q3). Test: an organisation with no complete run for 27 hours counts as 1; a new organisation and a suspended one count as 0 |
| NFR13.3 | Email results are measured | U2's existing `ce_email_jobs_total{kind, result}` counts the new `notification` kind; `notification_emails_capped_total` counts emails held back by the cap (NFR10.3) |
| NFR13.4 | Failures are logged without content | One log line per failed item or email, with organisation id, item or notification id and error code only; never a title, an email address or a provider's error text |
| NFR13.5 | Health is unchanged | U7 adds no container; the existing `api` and `worker` health checks cover it (C8) |

## Sources
- `nfr-requirements-questions.md` Q3.
- `inception/contract-design/contract-summary.md` C8.
- `inception/requirements-analysis/requirements.md` NFR13.
