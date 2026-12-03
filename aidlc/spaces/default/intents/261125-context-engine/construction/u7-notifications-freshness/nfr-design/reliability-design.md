# Reliability Design — U7 notifications and freshness

## The daily check (Q4: in `api`'s job runner)

```mermaid
flowchart TD
  S[api timer every 10 min, past 06:00 UTC] --> F[active organisations with no FreshnessRun today]
  F --> J[enqueue freshness.daily-check per organisation, key freshness:runDate]
  J --> H[handler: read stale items]
  H --> I[per item: own transaction]
  I --> E[step 5: queue capped emails]
  E --> R[upsert FreshnessRun]
  R -->|truncated and n < 3| N[enqueue freshness:runDate:cont:n+1]
  N --> H
```
<!-- Text fallback: a 10-minute timer in api, once past 06:00 UTC, enqueues one daily-check job per organisation; the handler reminds item by item, queues capped emails, upserts its run row, and enqueues a follow-up when it ran out of time, at most three times. -->

| Requirement | Design |
|---|---|
| NFR10.1 email never blocks | Non-reminder kinds: Notify enqueues `email.send` through C3 `JobQueue.enqueue` with the caller's transaction, so the job exists only if the notice does. Reminders: step 5 queues from rows with `email_queued_at is null`, one transaction per recipient that sets `email_queued_at` and enqueues together. The worker's U2 handler retries 3 times with backoff, then dead-letters |
| NFR10.2 safe to run twice | Job keys; ReminderLog insert on-conflict-do-nothing, then skip; Notify's same-day key; FreshnessRun upsert. Test: two handlers for the same organisation and date run at once, one reminder per stale item |
| NFR10.3 email cap | Step 5 counts, per recipient and run date, rows already queued (`email_queued_at is not null`), and queues the oldest-due unqueued ones until 10. When some stay unqueued, it writes `more_waiting = <their number>` on the last row it queued. Follow-ups queue nothing once 10 are queued and leave `more_waiting` as it was |
| NFR10.4 fixed time, finishes | A 10-minute timer in `api` (pg-boss cron is off in this project, and a cron job has no organisation for C3): once past 06:00 UTC it lists active organisations through `sys` and, for each with no FreshnessRun row for today, enqueues under `withOrganisation` with key `freshness:<runDate>`. The same tick is the catch-up after downtime. The timer is stopped with the runner. `freshness.daily-check` is added to `JOB_TYPES` so its queue and dead-letter queue exist. Follow-ups at most 3 per date; the third truncated run is recorded incomplete and the rest wait for tomorrow |
| NFR10.5 one bad item does not stop the run | Each item's transaction is wrapped; an error is logged (item id, error code), counted as `failed`, and the loop continues. An item archived since the list was read is skipped. Items with no recipient write no ReminderLog row and are counted `no-recipient` |
| NFR10.6 unreadable stale list fails the job | The `staleItems` read is outside the per-item guard; its error propagates, so the runner retries the job per C3 and nothing was written |
| NFR10.7 only today or yesterday | Handler checks `runDate` first and throws a `retryable: false` error otherwise |
| NFR10.8 a stopping `api` does not cut a run in half | The runner's `stop()` waits for the running job (U1 graceful shutdown); the run is bounded (NFR4.2), so the wait is short. A job killed anyway is retried and BR1.1 makes the retry safe |

Notify's same-day key uses `insert ... on conflict do nothing returning notification_id`; no row back means a repeat, and Notify returns without queuing email. This fixes U3's retry note in `deactivation.ts`.

## Sources
- `../nfr-requirements/reliability-requirements.md`.
- `../functional-design/functional-spec.md` W1, W2.
- `nfr-design-questions.md` Q2, Q4.
- `inception/contract-design/contract-summary.md` C3.
