<!-- INVARIANT: examples are single-line HTML comments so a fresh template parses to total=0 (MEMORY_EMPTY). Do NOT un-comment or split across lines. t100 guards this. -->
> This file is kept up to date automatically while the stage runs.

## Interpretations
<!-- example: 2026-05-29T10:14:32Z — chose REST over GraphQL; the consuming team only needs CRUD, revisit if subscriptions land -->
- 2026-12-16T12:00:00Z — AC4.1.3 "an item the agent may not read" is tested with another organisation's item: agents read by role across their organisation, so there is no narrower per-item restriction to hit.
- 2026-12-16T12:00:00Z — "the account name" on an agent proposal is checked where the owner sees it, the item page's open proposals (`GET /v1/items/{id}`); `GET /v1/proposals/{id}` does not resolve names today and was left as it is.
- 2026-12-16T12:00:00Z — the read limit applies to the three read tools only; `propose_change` keeps U6's own limit and `ask` the shared answer limit, as SD4 says.

## Deviations
<!-- example: 2026-05-29T10:14:32Z — skipped the optional caching layer the stage prose suggested; the dataset is small enough that it adds risk -->
- 2026-12-16T13:10:00Z — after PR #28's first CI run the MCP load scenario (plan Step 11) dropped from 20 × 270 to 20 × 30 calls a minute: 90 a second queued to a 66 s p95 on the CI runner (about 57 a second served). The person chose everyday load; the 300-a-minute per-agent cap stays as a runaway-agent limit. NFR4.1, PD5 and the infrastructure records updated. Also `scripts/test/check-isolation.u1.test.ts` now expects `ask` in the tool list.
- 2026-12-16T12:00:00Z — the MCP server receives `limits.read` and `limits.answer` functions built in `app.ts` instead of the database handle: the C7 lint rule forbids `api/src/mcp/**` from naming `Db`. Same behaviour.
- 2026-12-16T12:00:00Z — the route isolation test is named `isolation: GET /v1/service-accounts`, the form `scripts/check-isolation.ts` requires, not `isolation: route GET …`.
- 2026-12-16T12:00:00Z — `test/load/u3-paths.txt` gains only `api/src/mcp/**`; `api/src/db/**` and `api/src/access/**` already cover the two other files the plan names.
- 2026-12-16T12:00:00Z — a refused MCP read also increments the existing `ce_rate_limited_total{limit="mcp_read"}`, like the other limits.

## Tradeoffs
<!-- example: 2026-05-29T10:14:32Z — picked TDD over BDD this run; the team is unit-first and the domain is well-understood -->
- 2026-12-16T12:00:00Z — the tool deadline is `min(outer statementTimeoutMs scope, 10 s)`, so a test lowers it to 200 ms without a test-only option; production has no outer scope.
- 2026-12-16T12:00:00Z — the deadline test holds an exclusive lock on `item_versions` and the internal-error test renames `item_search` for one call, inside the test file's own database, rather than adding seams to inject failures.

## Open questions
<!-- example: 2026-05-29T10:14:32Z — confirm the retention window with compliance before the next stage hardens the schema -->
- 2026-12-16T12:00:00Z — NFR2.3, NFR2.4 (timings) and NFR10.5 (database down) have no dedicated test because the approved plan has none; decide whether Build and Test should add them.
- 2026-12-16T12:00:00Z — NFR5.11 says 256 KB but SD8 and the plan keep Fastify's 1 MB default; confirm which is wanted.
- 2026-12-16T12:00:00Z — the `claude mcp add --transport http … --header …` command shown to Admins was not checked against current Claude Code docs (the documentation lookup was unavailable).
