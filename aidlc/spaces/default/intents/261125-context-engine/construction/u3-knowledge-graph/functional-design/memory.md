<!-- INVARIANT: examples are single-line HTML comments so a fresh template parses to total=0 (MEMORY_EMPTY). Do NOT un-comment or split across lines. t100 guards this. -->
> This file is kept up to date automatically while the stage runs.

## Interpretations
<!-- example: 2026-05-29T10:14:32Z — chose REST over GraphQL; the consuming team only needs CRUD, revisit if subscriptions land -->
- 2026-11-30T15:00:00Z — Q3 was answered in the person's own words ("depends on meta context rules"); read as contexts carrying approval rules, confirmed through Q4 and the summary.
- 2026-11-30T15:00:00Z — the default with no rule anywhere is "item owners or nearest context owners", taken from the person's example ("Maria or Priya" once "Cut costs" is gone) and confirmed in the summary.

## Deviations
<!-- example: 2026-05-29T10:14:32Z — skipped the optional caching layer the stage prose suggested; the dataset is small enough that it adds risk -->
- 2026-11-30T15:00:00Z — removing a departed owner is a system change without a proposal (OwnershipChange), the one exception to "every change through a proposal", as the component catalogue requires KnowledgeGraph to unown on deactivation.
- 2026-11-30T15:00:00Z — new requirements FR1.5, FR1.6, FR3.7, FR3.8 were written into requirements.md with their origin, and three additive C7 operations into contract-summary.md.

## Tradeoffs
<!-- example: 2026-05-29T10:14:32Z — picked TDD over BDD this run; the team is unit-first and the domain is well-understood -->
- 2026-11-30T15:00:00Z — "unowned" and "stale" are derived on read, not stored, so they can never disagree with the owners list or the dates.

## Open questions
<!-- example: 2026-05-29T10:14:32Z — confirm the retention window with compliance before the next stage hardens the schema -->
- 2026-11-30T15:00:00Z — whether graph traversal or search moves to Rust is left to U3's NFR stages, as the units file says.
