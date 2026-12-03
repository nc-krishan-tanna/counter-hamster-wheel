## Review

**Verdict:** READY
**Reviewer:** aidlc-architecture-reviewer-agent
**Date:** 2026-12-02T16:39:36Z
**Iteration:** 1
**Verdict Dictated:** no

### Findings

| ID | Severity | Location | Finding | Required action | Status |
|---|---|---|---|---|---|
| R-01 | Minor | api/src/freshness/attention.ts > ownedBy and unownedDueBy (`MAX_CANDIDATES` slices) | The candidate lists are cut at 1,000 before they are sorted by due date. `itemsOwnedBy` returns items ordered by item id and `staleItems` orders by last review, not by due date. A person with more than 1,000 owned items, or an Approver with more than 1,000 unowned due items, can lose the earliest-due entries, and `leftOut` then undercounts. `unownedDueBy` also calls `expandToPeople` once per item, up to 1,000 sequential queries per request. | Sort by due date before cutting, or record in the plan that the bound is a known shortcut. Batch the unowned check. This is not blocking at current scale. | New |
| R-02 | Minor | api/src/metrics.ts > `overdueGauge` collect (`hashMap = {}`) | The error path empties a private prom-client field so the alert fires on a missing series. The shortcut is labelled and the alerts test covers the behaviour, but a prom-client upgrade could silently turn it into a no-op, and the alert would then read the stale value. | Keep the shortcut comment. Add a test that pins the prom-client version behaviour, or track the item in the debt ledger. | New |
| R-03 | Minor | api/src/freshness/daily-check.ts > run row (`complete: !truncated`) | A run in which items failed (`counts.failed > 0`) is stored as complete, so the overdue alert stays quiet even when every item failed. The failures are visible only in the `stale item reminder failed` logs and the `failed` metric. | Optional: alert on `ce_freshness_reminders_total{result="failed"}`, or write `complete` as false when every item failed. | New |
| R-04 | Minor | api/src/freshness/confirm.ts, eslint.config.js (files override) | The lint exception lets `confirm.ts` import all of `KnowledgeGraphWriter`, not only `recordConfirmation`. It is file-scoped, keeps the other import restrictions, and matches U3 BR3.2, so it is sound. Lint cannot stop the file calling other writer methods. | Optional: re-export a narrow `recordConfirmation` from the knowledge-graph index so the exception can be removed later. | New |

### Validation Tool Results

| Tool | Result | Interpretation |
|---|---|---|
| `npx vitest run --coverage.enabled=false u7.test` | PASS: 15 files, 103 tests | Matches code-summary.md. `e2e/w-freshness.u7.test.ts` was not run (needs the container stack), as the summary states. |

### Summary

I traced the code against the design and found no correctness or security defects.

- **Notify:** it checks the kind, subject and recipient, applies the same-day key through the unique `created_on` column, and queues email in the caller's transaction. It correctly skips email for `item-stale` and for service accounts.
- **Daily check:** each item runs in its own transaction with a re-check, the 7-day rule is tied to the current review (`reviewed_at = last_reviewed_at`), and follow-up keys `:cont:n` are capped at 3. The 10-per-day email cap is serialised by an advisory lock and puts `moreWaiting` on the last email queued.
- **Start timer:** it starts after 06:00 UTC and skips dates that already have a run row.
- **Migration 0017:** RLS is enabled on all four tables and `ce_worker` gets no grants. The security-definer function is executable by `ce_system` only. Because RLS is enabled but not forced, the function's owner can read `freshness_runs`.

The listed deviations are sound. The findings are Minor and do not block.
