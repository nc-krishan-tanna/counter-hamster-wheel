# Performance Requirements — U7 notifications and freshness

No speed targets are set before the MVP (U1 Q8 and Q10). U7 measures (see `observability-requirements.md`) and keeps the bounds below. Answers are in `nfr-requirements-questions.md` (summary confirmed).

| ID | Requirement | Measure |
|---|---|---|
| NFR4.2 | Each daily-check run is bounded | It stops taking new items after 50 seconds, logs its counts with `truncated: true` and enqueues a follow-up as `reliability-requirements.md` NFR10.4 says. Test: with a short time limit injected, a run of many items stops early and says so |
| NFR4.3 | Each email send is bounded | 10-second send timeout, as for U2's emails |
| NFR4.4 | The stale-and-due list is bounded | At most 200 rows; the answer is `{ entries, upToDate, leftOut }`, where `leftOut` counts rows not shown (W4). Every read feeding it is bounded too: owned items per person or group, and unowned items for Approvers and Admins, each read at most 1,000 ids. Test: 201 due items give 200 rows and `leftOut` 1 |
| NFR4.5 | The inbox is paged | `GET /notifications` uses C1 cursor pagination, default 50, at most 200 per page |

## Sources
- `nfr-requirements-questions.md` (carried-in points).
- `../functional-design/functional-spec.md` W1, W4, W5.
- `inception/requirements-analysis/requirements.md` NFR4.
