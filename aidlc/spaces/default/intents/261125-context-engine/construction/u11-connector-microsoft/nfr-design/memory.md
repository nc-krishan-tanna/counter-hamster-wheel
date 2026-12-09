<!-- INVARIANT: examples are single-line HTML comments so a fresh template parses to total=0 (MEMORY_EMPTY). Do NOT un-comment or split across lines. t100 guards this. -->
> This file is kept up to date automatically while the stage runs.

## Interpretations
- 2026-12-08T10:10:00Z — no questions asked; Functional Design Q1-Q5, NFR Q1 B and the U10 pattern settled every point. Only security-design and logical-components apply to a library Unit.
<!-- example: 2026-05-29T10:14:32Z — chose REST over GraphQL; the consuming team only needs CRUD, revisit if subscriptions land -->

## Deviations
- 2026-12-08T10:10:00Z — R-01: chose to restate honestly that a refused Teams scope stops the whole check rather than add a per-scope error channel to C4 (consistent with the accepted vanished-scope behaviour); a drives-first page would stall forever on the Teams phase anyway, because U8 retries from the committed cursor.
<!-- example: 2026-05-29T10:14:32Z — skipped the optional caching layer the stage prose suggested; the dataset is small enough that it adds risk -->

## Tradeoffs
- 2026-12-08T10:10:00Z — R-02/R-03: a separate pending_token_hash column (migration 0019) instead of storing the pending hash in token_hash, so a renew fallback and a failed renew never touch the live subscription; costs one migration.
<!-- example: 2026-05-29T10:14:32Z — picked TDD over BDD this run; the team is unit-first and the domain is well-understood -->

## Open questions
- 2026-12-08T10:10:00Z — the roles claim, MSAL network client, download URL vs /content redirect, and the push route accepting an empty or text/plain handshake body are confirmed in the Code Generation plan.
<!-- example: 2026-05-29T10:14:32Z — confirm the retention window with compliance before the next stage hardens the schema -->
