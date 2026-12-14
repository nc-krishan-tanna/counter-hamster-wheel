<!-- INVARIANT: examples are single-line HTML comments so a fresh template parses to total=0 (MEMORY_EMPTY). Do NOT un-comment or split across lines. t100 guards this. -->
> This file is kept up to date automatically while the stage runs.

## Interpretations
<!-- example: 2026-05-29T10:14:32Z — chose REST over GraphQL; the consuming team only needs CRUD, revisit if subscriptions land -->
- 2026-12-14T11:30:05Z — Q1 (10 s for model-written answers) conflicted with AC4.1.1 and AC4.2.1 (5 s); resolved by the follow-up Q3: two-step chat reply (search first, then the AI answer), and MCP meets 5 s through its no-model tools. No requirement text was changed.

## Deviations
<!-- example: 2026-05-29T10:14:32Z — skipped the optional caching layer the stage prose suggested; the dataset is small enough that it adds risk -->

## Tradeoffs
<!-- example: 2026-05-29T10:14:32Z — picked TDD over BDD this run; the team is unit-first and the domain is well-understood -->
- 2026-12-14T11:30:05Z — The two-step reply needs no new U14 route: U16 calls search then answers. A streaming answer route was rejected as a new contract that is harder to test.
- 2026-12-14T11:30:05Z — Answer model budget 25 s so U14 always replies before the 30 s caller time-out, rather than letting callers time out with nothing.

## Open questions
<!-- example: 2026-05-29T10:14:32Z — confirm the retention window with compliance before the next stage hardens the schema -->
- 2026-12-14T11:30:05Z — U16's design must adopt the two-step reply (search then answer) to meet AC4.2.1; flag it when U16 is designed.
