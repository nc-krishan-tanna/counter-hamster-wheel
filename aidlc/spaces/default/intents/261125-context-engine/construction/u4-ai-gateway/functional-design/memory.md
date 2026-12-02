<!-- INVARIANT: examples are single-line HTML comments so a fresh template parses to total=0 (MEMORY_EMPTY). Do NOT un-comment or split across lines. t100 guards this. -->
> This file is kept up to date automatically while the stage runs.

## Interpretations
<!-- example: 2026-05-29T10:14:32Z — chose REST over GraphQL; the consuming team only needs CRUD, revisit if subscriptions land -->
- 2026-12-01T10:30:00Z — Q2 answer "all + open source" read as every major hosted provider plus open-source models; follow-up Q8 settled how (multi-provider library).
- 2026-12-01T10:30:00Z — AC6.6.2 read as: saving runs the connection test and keeps the settings even when it fails (BR1.5), so an Admin can set up a model while its provider is briefly down.
- 2026-12-01T10:30:00Z — A stored key that cannot be decrypted is treated as not configured rather than adding another unavailable reason (BR2.3).

## Deviations
<!-- example: 2026-05-29T10:14:32Z — skipped the optional caching layer the stage prose suggested; the dataset is small enough that it adds risk -->

## Tradeoffs
<!-- example: 2026-05-29T10:14:32Z — picked TDD over BDD this run; the team is unit-first and the domain is well-understood -->
- 2026-12-01T10:30:00Z — Worker model calls go through api (Q7): keys stay in one process, at the price of api holding connections up to 30 s for extraction calls.
- 2026-12-01T10:30:00Z — Vercel AI SDK over LiteLLM (Q8): no extra container for self-hosters; pin the version because majors move fast.

## Open questions
<!-- example: 2026-05-29T10:14:32Z — confirm the retention window with compliance before the next stage hardens the schema -->
