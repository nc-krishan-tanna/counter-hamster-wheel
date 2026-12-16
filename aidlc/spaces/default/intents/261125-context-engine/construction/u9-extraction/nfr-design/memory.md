<!-- INVARIANT: examples are single-line HTML comments so a fresh template parses to total=0 (MEMORY_EMPTY). Do NOT un-comment or split across lines. t100 guards this. -->
> This file is kept up to date automatically while the stage runs.

## Interpretations
<!-- example: 2026-05-29T10:14:32Z — chose REST over GraphQL; the consuming team only needs CRUD, revisit if subscriptions land -->

## Deviations
<!-- example: 2026-05-29T10:14:32Z — skipped the optional caching layer the stage prose suggested; the dataset is small enough that it adds risk -->
- 2026-12-15T15:40:00Z — Backfill moved to its own queue `content.backfill` with its own runner, instead of the NFR requirements' single queue with priority: the worker's runner runs taken jobs one after another, so priority could not let everyday work overtake a running backfill job (review 1 Major 2).

## Tradeoffs
<!-- example: 2026-05-29T10:14:32Z — picked TDD over BDD this run; the team is unit-first and the domain is well-understood -->
- 2026-12-15T15:30:00Z — No questions put to the person: the choices left were technical (lease mechanics, cap reservation, metric placement) with clear defaults.
- 2026-12-15T15:30:00Z — Alert windows are 15 minutes to fit api's existing alert sampler; the 1-hour and 7-day figures are left to the metrics scraper U20 adds.
- 2026-12-15T15:30:00Z — The 5-minute end-to-end target is asserted for pushed connections and reported for scheduled ones, since U8's scheduled detection alone can exceed 3 minutes (NFR review 2 Minor 3).

## Open questions
<!-- example: 2026-05-29T10:14:32Z — confirm the retention window with compliance before the next stage hardens the schema -->
