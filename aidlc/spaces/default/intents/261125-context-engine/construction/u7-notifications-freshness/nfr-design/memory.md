<!-- INVARIANT: examples are single-line HTML comments so a fresh template parses to total=0 (MEMORY_EMPTY). Do NOT un-comment or split across lines. t100 guards this. -->
> This file is kept up to date automatically while the stage runs.

## Interpretations
<!-- example: 2026-05-29T10:14:32Z — chose REST over GraphQL; the consuming team only needs CRUD, revisit if subscriptions land -->
- 2026-12-02T15:05:00Z — read U2's and U3's existing Notify calls (`support-session-opened`, `item.unowned`) as in U7's scope, since U7 replaces the placeholder they call; widened the functional design's kinds and BR2.1 (Q1)

## Deviations
<!-- example: 2026-05-29T10:14:32Z — skipped the optional caching layer the stage prose suggested; the dataset is small enough that it adds risk -->
- 2026-12-02T15:05:00Z — moved the daily check from a worker-called internal route to `api`'s job runner after finding U3's runner there (Q4); dropped the internal route and the 90 s worker timeout from the approved NFR requirements

## Tradeoffs
<!-- example: 2026-05-29T10:14:32Z — picked TDD over BDD this run; the team is unit-first and the domain is well-understood -->
- 2026-12-02T15:05:00Z — same-UTC-day dedupe for Notify instead of while-unread, so weekly reminders still land even when the last one was never opened (Q2)

## Open questions
<!-- example: 2026-05-29T10:14:32Z — confirm the retention window with compliance before the next stage hardens the schema -->
- 2026-12-02T15:05:00Z — notification retention still undecided; carried to Operation
