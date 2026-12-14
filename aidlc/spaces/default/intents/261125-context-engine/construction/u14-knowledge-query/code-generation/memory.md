<!-- INVARIANT: examples are single-line HTML comments so a fresh template parses to total=0 (MEMORY_EMPTY). Do NOT un-comment or split across lines. t100 guards this. -->
> This file is kept up to date automatically while the stage runs.

## Interpretations
<!-- example: 2026-05-29T10:14:32Z — chose REST over GraphQL; the consuming team only needs CRUD, revisit if subscriptions land -->
- 2026-12-14T12:30:00Z — Read access is role-level in U2 (no per-item restriction), so "item above the Reader's role" became an unknown-role test.
- 2026-12-14T12:30:00Z — A failed classification answers unavailable with results, following functional spec WF3 step 3 over the NFR design's "treat as question".

## Deviations
<!-- example: 2026-05-29T10:14:32Z — skipped the optional caching layer the stage prose suggested; the dataset is small enough that it adds risk -->
- 2026-12-14T12:30:00Z — End-to-end test checks the unavailable reply, not impact-then-draft: the stack has no model, and BR5.3 makes that path unavailable without one; the draft path is covered with the stub provider.
- 2026-12-14T12:30:00Z — Blank `q` on `/query/search` is now 422 (was an empty list); limit widened 200 to 500.
- 2026-12-14T12:30:00Z — The build was interrupted at step 20 by a login time-out and resumed by the same developer.

## Tradeoffs
<!-- example: 2026-05-29T10:14:32Z — picked TDD over BDD this run; the team is unit-first and the domain is well-understood -->
- 2026-12-14T12:30:00Z — Owners keep U1's `ref_id` shape in C1 so the search change stays additive.

## Open questions
<!-- example: 2026-05-29T10:14:32Z — confirm the retention window with compliance before the next stage hardens the schema -->
