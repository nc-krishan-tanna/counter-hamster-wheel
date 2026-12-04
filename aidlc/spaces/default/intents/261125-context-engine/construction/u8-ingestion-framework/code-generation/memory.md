<!-- INVARIANT: examples are single-line HTML comments so a fresh template parses to total=0 (MEMORY_EMPTY). Do NOT un-comment or split across lines. t100 guards this. -->
> This file is kept up to date automatically while the stage runs.

## Interpretations
<!-- example: 2026-05-29T10:14:32Z — chose REST over GraphQL; the consuming team only needs CRUD, revisit if subscriptions land -->
- 2026-12-03T16:00:00Z — Rust is not installed on the host; every cargo command runs in the pinned `rust:1.92-bookworm` image (the worker Dockerfile's build stage), with the repo mounted. Nothing was installed on the machine.
- 2026-12-03T16:00:00Z — Office and PDF fixtures need exact zip and xref bytes, so `test/fixtures/u8/build.ts` builds them deterministically and was run once to write the committed files; text fixtures were written directly.
- 2026-12-03T16:00:00Z — Step 17 needed BR4.1 health, the breaker counting and U7's three new kinds for the sync test's finish route, so `health.ts`, `breaker.ts`, the `connectorKindFailures` rule and the Notify changes were written there; Steps 19 and 20 then test them in full.
- 2026-12-03T16:00:00Z — a suspended organisation is refused by U2's pipeline (403 `organisation-suspended`) before the sync-start route runs; the worker's client turns that answer into `skip`, so the job completes as planned.
- 2026-12-03T16:00:00Z — Garage answers 400, not S3's 403, to an expired presigned link, and lists a missing key as `NoSuchKey` in DeleteObjects; the store counts that as deleted and the test accepts either refusal status.
- 2026-12-03T16:00:00Z — a hash a document had before (A, B, A) points the document back at that version: the entity's unique (sourceDocumentId, contentHash) leaves no room for a third row, and no `content.changed` is published for it.

## Deviations
<!-- example: 2026-05-29T10:14:32Z — skipped the optional caching layer the stage prose suggested; the dataset is small enough that it adds risk -->
- 2026-12-03T15:10:00Z — `content.changed` added to `JOB_TYPES` beside the plan's eight: U8 publishes it (C3) and pg-boss refuses to send to a queue `migrate` never created. A queue, not a data-model element; it also gains an isolation test.
- 2026-12-03T16:30:00Z — Step 19's health tests passed at first run: the code they cover was written in Step 17 for the sync test. No honest Red exists for them; a mutation (threshold 3 to 4) was run to show they fail when the rule is wrong, then reverted.
- 2026-12-03T15:10:00Z — the built-in upload connection per new organisation is created by an `AFTER INSERT ON organisations` trigger (as U3's built-in types), not inside `createOrganisationRows`: the seed inserts organisations directly, and the trigger covers every path in the same transaction.

## Tradeoffs
<!-- example: 2026-05-29T10:14:32Z — picked TDD over BDD this run; the team is unit-first and the domain is well-understood -->

## Open questions
<!-- example: 2026-05-29T10:14:32Z — confirm the retention window with compliance before the next stage hardens the schema -->
