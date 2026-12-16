<!-- INVARIANT: examples are single-line HTML comments so a fresh template parses to total=0 (MEMORY_EMPTY). Do NOT un-comment or split across lines. t100 guards this. -->
> This file is kept up to date automatically while the stage runs.

## Interpretations
<!-- example: 2026-05-29T10:14:32Z — chose REST over GraphQL; the consuming team only needs CRUD, revisit if subscriptions land -->

## Deviations
<!-- example: 2026-05-29T10:14:32Z — skipped the optional caching layer the stage prose suggested; the dataset is small enough that it adds risk -->
- 2026-12-15T15:45:00Z — Queue expiry raised from the NFR design's 600 s to 900 s, and both queues added to JOB_TYPES, settling NFR design review 2 Minors 1 and 2. Minors 3 (catch-all error wrap) and 4 (backlog re-send while a pg-boss retry is pending; dead-lettered waiting runs) are carried into the code plan.
- 2026-12-15T16:05:00Z — Alert names changed from the NFR design's hyphenated `extraction-slow` style to underscores with P2/P3 severities, so the existing uptime filter `^[a-z_]+ P[12] firing` sees them (infrastructure review 1). The NFR design names stand as the design intent; the code uses these.

## Tradeoffs
<!-- example: 2026-05-29T10:14:32Z — picked TDD over BDD this run; the team is unit-first and the domain is well-understood -->
- 2026-12-15T16:05:00Z — The CI end-to-end file proves only the no-model wiring (run waits as unavailable, status, held text, alert lines); the model path is proven in integration tests with the in-process model stand-in, because the CI stack has no provider and the live copy's real provider should not be spent by deploy checks.

## Open questions
<!-- example: 2026-05-29T10:14:32Z — confirm the retention window with compliance before the next stage hardens the schema -->
