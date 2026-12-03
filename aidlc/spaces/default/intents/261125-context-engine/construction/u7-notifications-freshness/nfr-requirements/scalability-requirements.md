# Scalability Requirements — U7 notifications and freshness

| ID | Requirement | Measure |
|---|---|---|
| NFR4.1 | Sized for an organisation of 100 people on one host, ready for a second `api` copy | `api` keeps no local state for U7: every inbox, preference, reminder and run row is in PostgreSQL, including the missed-run measure (NFR13.2). A second `api` or `worker` copy changes nothing: the job keys and the ReminderLog's unique row (BR1.1, BR1.5) stop double reminders. Test: the concurrent-run test in NFR10.2 |
| NFR4.6 | Growth of stored rows is known | Upper bounds: Notifications, one row per reminder per recipient, and reminders repeat weekly, so about (stale items × recipients) ÷ 7 rows a day; ReminderLog, at most one row per stale item per reminder day; FreshnessRun, one row per organisation per day plus follow-ups. All are indexed on the organisation and on recipient or item. U7 sets no retention; deciding one is an open question carried to Operation (functional design scope) |

## Sources
- `nfr-requirements-questions.md` (carried-in points).
- `../functional-design/functional-spec.md` (scope, W1).
- `inception/requirements-analysis/requirements.md` NFR4.
