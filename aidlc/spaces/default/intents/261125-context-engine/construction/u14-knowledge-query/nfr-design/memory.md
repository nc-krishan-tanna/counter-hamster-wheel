<!-- INVARIANT: examples are single-line HTML comments so a fresh template parses to total=0 (MEMORY_EMPTY). Do NOT un-comment or split across lines. t100 guards this. -->
> This file is kept up to date automatically while the stage runs.

## Interpretations
<!-- example: 2026-05-29T10:14:32Z — chose REST over GraphQL; the consuming team only needs CRUD, revisit if subscriptions land -->
- 2026-12-14T11:36:43Z — The NFR Requirements review's unbounded conversation latency is answered here by one 28 s request deadline with per-call budgets, not by changing the approved requirements.

## Deviations
<!-- example: 2026-05-29T10:14:32Z — skipped the optional caching layer the stage prose suggested; the dataset is small enough that it adds risk -->

## Tradeoffs
<!-- example: 2026-05-29T10:14:32Z — picked TDD over BDD this run; the team is unit-first and the domain is well-understood -->
- 2026-12-14T11:36:43Z — Q1: answers get their own 6-slot AI pool (additive pool option in U4) rather than raising U4's shared cap; a full pool replies unavailable at once instead of queueing.
- 2026-12-14T11:36:43Z — No search cache and no circuit breaker; each marked as a shortcut with its upgrade trigger.

## Open questions
<!-- example: 2026-05-29T10:14:32Z — confirm the retention window with compliance before the next stage hardens the schema -->
