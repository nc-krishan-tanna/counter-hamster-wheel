<!-- INVARIANT: examples are single-line HTML comments so a fresh template parses to total=0 (MEMORY_EMPTY). Do NOT un-comment or split across lines. t100 guards this. -->
> This file is kept up to date automatically while the stage runs.

## Interpretations
<!-- example: 2026-05-29T10:14:32Z — chose REST over GraphQL; the consuming team only needs CRUD, revisit if subscriptions land -->

## Deviations
- 2026-12-08T10:30:00Z — BR3.8 (channel-meeting transcripts) deferred and BR2.3 narrowed to people and groups: Microsoft's getAllTranscripts does not cover channel meetings and no app-only route is documented (person chose Q2 A).
- 2026-12-08T10:30:00Z — permissions read from the token's roles claim despite Microsoft's opaque-token advice (person chose Q1 A); no Application.Read.All.
<!-- example: 2026-05-29T10:14:32Z — skipped the optional caching layer the stage prose suggested; the dataset is small enough that it adds risk -->

## Tradeoffs
<!-- example: 2026-05-29T10:14:32Z — picked TDD over BDD this run; the team is unit-first and the domain is well-understood -->

## Open questions
<!-- example: 2026-05-29T10:14:32Z — confirm the retention window with compliance before the next stage hardens the schema -->
