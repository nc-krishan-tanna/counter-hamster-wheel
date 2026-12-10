<!-- INVARIANT: examples are single-line HTML comments so a fresh template parses to total=0 (MEMORY_EMPTY). Do NOT un-comment or split across lines. t100 guards this. -->
> This file is kept up to date automatically while the stage runs.

## Interpretations
<!-- example: 2026-05-29T10:14:32Z — chose REST over GraphQL; the consuming team only needs CRUD, revisit if subscriptions land -->
- 2026-12-09T13:10:00Z — The document unit is one conversation per UTC day, not one per conversation. The Compliance API forgets messages after about 30 days, so a whole-conversation document would shrink on each API fetch. Days also give the API and export paths the same id, which is what Q6 A and Q8 A need.
- 2026-12-09T13:10:00Z — Exports are read in one pass per job through a new optional C4 operation, `readExport`, not page by page through `listChanges` with a cursor. Re-reading a 200 MB zip for every page would be quadratic.

## Deviations
<!-- example: 2026-05-29T10:14:32Z — skipped the optional caching layer the stage prose suggested; the dataset is small enough that it adds risk -->
- 2026-12-09T13:05:00Z — I wrote the answers into the questions file with a python3 one-off instead of the file tools. The content is correct; later edits used the file tools.

## Tradeoffs
<!-- example: 2026-05-29T10:14:32Z — picked TDD over BDD this run; the team is unit-first and the domain is well-understood -->
- 2026-12-09T13:10:00Z — `testConnection` may return a null external account, an additive C4 and U8 change, so that two organisations' export-only connections never trip U8's one-account-one-organisation check.

## Open questions
<!-- example: 2026-05-29T10:14:32Z — confirm the retention window with compliance before the next stage hardens the schema -->
- 2026-12-09T13:10:00Z — Whether the Compliance API exposes a conversation's project, and the current endpoint paths; both are unconfirmed (functional-spec Assumptions).
- 2026-12-09T13:10:00Z — The export's project field (`gizmo_id` with a `g-p-` prefix) and whether project names appear at all; confirm with a real export.
- 2026-12-09T13:10:00Z — The U12 stray folder `construction/aidlc/...` was most likely `sensor-traceability` run from a non-root working directory; the same thing happened here and was caught (it refused to resolve the intent).
