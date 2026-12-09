<!-- INVARIANT: examples are single-line HTML comments so a fresh template parses to total=0 (MEMORY_EMPTY). Do NOT un-comment or split across lines. t100 guards this. -->
> This file is kept up to date automatically while the stage runs.

## Interpretations
<!-- example: 2026-05-29T10:14:32Z — chose REST over GraphQL; the consuming team only needs CRUD, revisit if subscriptions land -->

- 2026-12-09T10:50:00Z — no questions asked: the functional design answers, U8's design and U11's pattern settle every point; only security-design, logical-components and traceability apply to a library unit
- 2026-12-09T10:50:00Z — the design settles the six NFR Requirements review findings in a table at the top, as U11's did

## Deviations
- 2026-12-09T10:50:00Z — the NFR5.27 source substring test is replaced by a recorder test of the Slack methods actually requested (R-04)
- 2026-12-09T10:50:00Z — the NFR5.31 threat answer "the next check reads again" is withdrawn; event loss is designed for and counted instead (R-01)
<!-- example: 2026-05-29T10:14:32Z — skipped the optional caching layer the stage prose suggested; the dataset is small enough that it adds risk -->

## Tradeoffs
<!-- example: 2026-05-29T10:14:32Z — picked TDD over BDD this run; the team is unit-first and the domain is well-understood -->

- 2026-12-09T10:50:00Z — raised U8's per-token push limit to 600 a minute for pushSetup manual kinds only, rather than for every kind; Google and Microsoft push far less and keep 60
- 2026-12-09T10:50:00Z — event losses are operator metrics with an alert, not a per-connection Settings field; BR6.3's limits already tell the Admin what a lost event means

## Open questions
- 2026-12-09T10:50:00Z — Code Generation must confirm against Slack's docs: x-oauth-scopes on auth.test, the Events API 30,000-an-hour delivery limit, retry schedule, and auto-disabling of failing subscriptions
<!-- example: 2026-05-29T10:14:32Z — confirm the retention window with compliance before the next stage hardens the schema -->
