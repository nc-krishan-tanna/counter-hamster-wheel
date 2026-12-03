# Performance Design — U7 notifications and freshness

No speed targets are set before the MVP; U7 keeps every piece of work bounded and measures it (`observability-design.md`).

| Requirement | Design |
|---|---|
| NFR4.2 daily check bounded | The handler takes a deadline of start + 50 s (injectable for tests). Before each item it checks the deadline; once past, it stops taking items, runs step 5 (email queueing) for what it did, upserts the FreshnessRun row with `complete = false`, and enqueues the follow-up `freshness:<runDate>:cont:<n+1>` when `n < 3`. Items are processed earliest-due first, so a cut run leaves the newest stale items for the follow-up |
| NFR4.3 email send bounded | Unchanged U2 worker path: 10 s send timeout. The `notification` lookup is a single-row read by primary key plus the subject's title |
| NFR4.4 stale-and-due list bounded | Candidate ids come from U3 `itemsOwnedBy` per person and per group (`groupsOf`), each capped at 1,000 ids, plus, for Approvers and Admins, unowned active items capped at 1,000. Titles and dates come from one U3 `getItems` call. Due dates are computed in memory, sorted by `dueAt, itemId`, cut at 200; `leftOut` is the count beyond 200 |
| NFR4.5 inbox paged | Keyset pagination on `(created_at desc, notification_id desc)` with U2's cursor helper; default 50, max 200. Subject titles for the page are read in one query per subject type |

## Indexes

- `notifications (organisation_id, recipient_id, created_at desc, notification_id desc)`: the inbox page.
- `notifications (organisation_id, recipient_id, run_date) where kind = 'item-stale' and email_queued_at is null`: step 5's not-yet-emailed reminders.
- The same-day unique key (Q2) doubles as the lookup for repeats.
- `reminder_log (organisation_id, item_id, run_date)` unique: BR1.1 and BR1.3's latest-row read.
- `freshness_runs (organisation_id, run_date, attempt)` unique.

## Sources
- `../nfr-requirements/performance-requirements.md`.
- `../functional-design/functional-spec.md` W1, W4, W5.
