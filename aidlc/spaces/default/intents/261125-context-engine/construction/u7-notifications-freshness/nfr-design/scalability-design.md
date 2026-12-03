# Scalability Design — U7 notifications and freshness

| Requirement | Design |
|---|---|
| NFR4.1 one host, ready for a second copy | All U7 state is in PostgreSQL. Two `api` copies both run the job runner; pg-boss hands each job to one of them, and job keys (`freshness:<runDate>`, `:cont:<n>`) stop duplicate enqueues: `JobQueue.enqueue` takes an advisory lock per key and returns the existing job. If two runs still overlap, the ReminderLog unique row (insert on-conflict-do-nothing inside each item's transaction) and the notifications same-day key stop double reminders. The start timer runs in every copy; the key makes their enqueues one job. Test: the concurrent-run test of NFR10.2 |
| NFR4.6 known growth | Row bounds as stated in the requirement; every table is indexed on organisation plus recipient or item (`performance-design.md`). No retention in U7: the open question goes to Operation |

Fan-out: one job per active organisation. The daily check has its own runner instance in `api` (registered only for `freshness.daily-check`), so a 50-second run never delays U3's `user.deactivated` jobs. That runner is serial, so organisations run one after another on a copy; with a 50-second bound each, 100 organisations finish well within the day, and a second copy shares the work.

## Sources
- `../nfr-requirements/scalability-requirements.md`.
- `nfr-design-questions.md` Q4.
