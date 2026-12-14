<!-- INVARIANT: examples are single-line HTML comments so a fresh template parses to total=0 (MEMORY_EMPTY). Do NOT un-comment or split across lines. t100 guards this. -->
> This file is kept up to date automatically while the stage runs.

## Interpretations
<!-- example: 2026-05-29T10:14:32Z — chose REST over GraphQL; the consuming team only needs CRUD, revisit if subscriptions land -->
- 2026-12-14T11:17:58Z — "Labels for pending knowledge" read as a pendingChange flag on approved citations, never pending text in answers; FR7.2 and C2's "approved or pending" are met by separate status, freshness and pendingChange fields.
- 2026-12-14T11:17:58Z — The gap offer is returned to the caller, and the caller (web, chat bot) sends U6's POST /gap-requests on acceptance; U14 never creates a gap itself, so declining creates nothing by construction.

## Deviations
<!-- example: 2026-05-29T10:14:32Z — skipped the optional caching layer the stage prose suggested; the dataset is small enough that it adds risk -->
- 2026-12-14T11:17:58Z — Rules name other units' rules by what they say, not by number; the traceability check counts any BR number in rules.md as this Unit's and flagged U3 and U6 numbers as orphans.

## Tradeoffs
<!-- example: 2026-05-29T10:14:32Z — picked TDD over BDD this run; the team is unit-first and the domain is well-understood -->
- 2026-12-14T11:17:58Z — Life summary approvers, dates and flags come from the history record rather than the model, so AC3.6.1 is guaranteed by code; the model only writes one line per change, and output missing an entry counts as unavailable.
- 2026-12-14T11:17:58Z — Retention days are worked out at read and sweep time rather than stored per conversation, so an Admin's change applies to every conversation at once (Q3).
- 2026-12-14T11:17:58Z — Answers use the top 8 readable search results; more context costs latency against the 5-second target (NFR2), fewer risks missing the right item.

## Open questions
<!-- example: 2026-05-29T10:14:32Z — confirm the retention window with compliance before the next stage hardens the schema -->
- 2026-12-14T11:17:58Z — Time budgets for the search-words and answer calls, and rate limits for answers and conversations, are left to NFR Requirements.
