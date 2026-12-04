<!-- INVARIANT: examples are single-line HTML comments so a fresh template parses to total=0 (MEMORY_EMPTY). Do NOT un-comment or split across lines. t100 guards this. -->
> This file is kept up to date automatically while the stage runs.

## Interpretations
<!-- example: 2026-05-29T10:14:32Z — chose REST over GraphQL; the consuming team only needs CRUD, revisit if subscriptions land -->

- 2026-12-03T11:27:37Z — Scope of U8 read from unit-of-work.md, C3, C4 and components (Ingestion); the real connectors (U10 to U13) and Settings screens (U19) stay out, so U8 needs a fake/test connector to prove the contract end to end.
- 2026-12-03T11:27:37Z — Treated NFR1 (95% within 5 minutes) as binding on U8's sync interval, since polling delay eats into extraction's budget; asked as Q1 rather than assumed.

## Deviations
<!-- example: 2026-05-29T10:14:32Z — skipped the optional caching layer the stage prose suggested; the dataset is small enough that it adds risk -->
- 2026-12-03T11:27:37Z — Questions use the `## Q<n>. [trade] title` heading the current protocol asks for, unlike U7's `## Question n` file.

## Tradeoffs
<!-- example: 2026-05-29T10:14:32Z — picked TDD over BDD this run; the team is unit-first and the domain is well-understood -->
- 2026-12-03T11:27:37Z — Person leaned event-based over cron (Q1); explained the worker is always running so polling costs provider calls not machines; settled on event-first with a 15-minute safety check (2 minutes without push), push added per connector in U10 to U13.
- 2026-12-03T11:27:37Z — Under the discard policy U8 still has to hand text to extraction, so text is held until U9 releases it or 7 days; a paragraph-hash index is always kept so AC1.7.2 (only changed parts) works without old text.
- 2026-12-03T11:27:37Z — Push verification needs connector code in `api` (worker is not publicly routed), so the registry is shared by both containers; `api` uses only testConnection, describeScopes and verifyPush.

## Open questions
<!-- example: 2026-05-29T10:14:32Z — confirm the retention window with compliance before the next stage hardens the schema -->
