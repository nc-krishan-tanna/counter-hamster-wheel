<!-- INVARIANT: examples are single-line HTML comments so a fresh template parses to total=0 (MEMORY_EMPTY). Do NOT un-comment or split across lines. t100 guards this. -->
> This file is kept up to date automatically while the stage runs.

## Interpretations
<!-- example: 2026-05-29T10:14:32Z — chose REST over GraphQL; the consuming team only needs CRUD, revisit if subscriptions land -->

## Deviations
<!-- example: 2026-05-29T10:14:32Z — skipped the optional caching layer the stage prose suggested; the dataset is small enough that it adds risk -->
- 2026-12-09T14:40:00Z — after the person chose Q1 C, edited approved upstream text: per-conversation cap 50 MB to 20 MB (BR5.3, NFR5.35, NFR12.26), import memory 512 MB to 256 MB (NFR4.15). Also dropped NFR12.27's internal bytes route: the worker already holds the organisation-scoped object store (worker/src/ingestion/index.ts), so it reads ranges directly.

## Tradeoffs
- 2026-12-09T14:40:00Z — the person kept the worker at 1 GB and accepted skipping conversations over 20 MB, so imports get their own one-slot pool instead of queueing behind document uploads.

## Tradeoffs
<!-- example: 2026-05-29T10:14:32Z — picked TDD over BDD this run; the team is unit-first and the domain is well-understood -->

## Open questions
- 2026-12-09T14:50:00Z — review-02 Minors carried to the code plan's Review follow-ups: daily orphan clean-up means a crashed import can hold the one-per-person cap up to a day; a claim-busy skip fails the import instead of requeueing; a 20 MB conversation of many tiny nodes may exceed the heap estimate; the 256 MB worker baseline is unmeasured (Infrastructure Design). Both review-02 Majors (queue options in db/src/queues.ts, page bounded by serialised bytes) were fixed in the design after the READY verdict.
<!-- example: 2026-05-29T10:14:32Z — confirm the retention window with compliance before the next stage hardens the schema -->
