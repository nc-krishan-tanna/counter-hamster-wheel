<!-- INVARIANT: examples are single-line HTML comments so a fresh template parses to total=0 (MEMORY_EMPTY). Do NOT un-comment or split across lines. t100 guards this. -->
> This file is kept up to date automatically while the stage runs.

## Interpretations
<!-- example: 2026-05-29T10:14:32Z — chose REST over GraphQL; the consuming team only needs CRUD, revisit if subscriptions land -->

## Deviations
<!-- example: 2026-05-29T10:14:32Z — skipped the optional caching layer the stage prose suggested; the dataset is small enough that it adds risk -->

## Tradeoffs
<!-- example: 2026-05-29T10:14:32Z — picked TDD over BDD this run; the team is unit-first and the domain is well-understood -->
- 2026-12-10T09:00:00Z — load-u13 check 1 measured 292 MB against 256 MB; the person chose to raise the import budget to 320 MB rather than rework the code or cut the conversation cap. Check 2's fallback (worker mem_limit 1280m) leaves room. Updated test/load/u13.load.ts, deploy/README.md, NFR4.15 and the security design limits table; the approved plan text is left as approved.
- 2026-12-10T10:00:00Z — CI on Linux measured load-u13 check 1 at 322 MB against 320 MB (macOS 292 MB; Linux RSS reads higher); the person raised the import allowance to 384 MB rather than rework memory use. Check 2 on CI: 570 MB against 704 MB.
- 2026-12-09T18:00:00Z — the person chose to build the export upload only; the Compliance API link is deferred because its message format and project ids could not be confirmed (reference behind admin sign-in).

## Open questions
<!-- example: 2026-05-29T10:14:32Z — confirm the retention window with compliance before the next stage hardens the schema -->
