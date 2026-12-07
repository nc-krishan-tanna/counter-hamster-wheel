<!-- INVARIANT: examples are single-line HTML comments so a fresh template parses to total=0 (MEMORY_EMPTY). Do NOT un-comment or split across lines. t100 guards this. -->
> This file is kept up to date automatically while the stage runs.

## Interpretations
<!-- example: 2026-05-29T10:14:32Z — chose REST over GraphQL; the consuming team only needs CRUD, revisit if subscriptions land -->

## Deviations
<!-- example: 2026-05-29T10:14:32Z — skipped the optional caching layer the stage prose suggested; the dataset is small enough that it adds risk -->

## Tradeoffs
<!-- example: 2026-05-29T10:14:32Z — picked TDD over BDD this run; the team is unit-first and the domain is well-understood -->
- 2026-12-03T12:10:00Z — The person chose a Rust extraction tool over Node libraries or Tika; run as a child process per file, which also gives crash and memory isolation for hostile uploads. First Rust in the project.
- 2026-12-03T12:10:00Z — Credentials reuse U4's sealing; the worker now needs AI_KEY_ENCRYPTION_KEYS too, which widens where the keyring lives (accepted in Q1).

## Open questions
<!-- example: 2026-05-29T10:14:32Z — confirm the retention window with compliance before the next stage hardens the schema -->
- 2026-12-03T12:10:00Z — MinIO's community image availability and AGPL licence: pick the Compose S3 server in infrastructure design.
- 2026-12-03T12:10:00Z — The person chose no U8 latency target (Q5); U8 still exports push-to-job and save-to-job timings so NFR1 can be attributed later.
