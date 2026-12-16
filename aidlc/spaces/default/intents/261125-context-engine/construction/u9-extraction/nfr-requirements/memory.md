<!-- INVARIANT: examples are single-line HTML comments so a fresh template parses to total=0 (MEMORY_EMPTY). Do NOT un-comment or split across lines. t100 guards this. -->
> This file is kept up to date automatically while the stage runs.

## Interpretations
<!-- example: 2026-05-29T10:14:32Z — chose REST over GraphQL; the consuming team only needs CRUD, revisit if subscriptions land -->

## Deviations
<!-- example: 2026-05-29T10:14:32Z — skipped the optional caching layer the stage prose suggested; the dataset is small enough that it adds risk -->
- 2026-12-15T15:18:08Z — The functional-design review's open Major (document lock across separate worker calls) and Minor (reverting hash) are settled here as NFR10.2 (a 2-minute lease with takeover) and NFR10.3 (a superseded run reopens), rather than by editing the reviewed design.
- 2026-12-15T15:18:08Z — Backfill (Q3) needs U8 to mark first-sync content: content.changed gains `backfill`, and the job interface gains a priority option; both are small additive changes to earlier units.

## Tradeoffs
<!-- example: 2026-05-29T10:14:32Z — picked TDD over BDD this run; the team is unit-first and the domain is well-understood -->
- 2026-12-15T15:18:08Z — NFR1.1 is measured over everyday, never-deferred changes; time spent waiting for a down model or the daily cap is reported apart, since content cannot be read then.

## Open questions
<!-- example: 2026-05-29T10:14:32Z — confirm the retention window with compliance before the next stage hardens the schema -->
