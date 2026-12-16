<!-- INVARIANT: examples are single-line HTML comments so a fresh template parses to total=0 (MEMORY_EMPTY). Do NOT un-comment or split across lines. t100 guards this. -->
> This file is kept up to date automatically while the stage runs.

## Interpretations
<!-- example: 2026-05-29T10:14:32Z — chose REST over GraphQL; the consuming team only needs CRUD, revisit if subscriptions land -->
- 2026-12-15T16:46:07Z — export runs (U13 imports) are not backfill: only a first sync and its continuations go to `content.backfill`, so an imported ChatGPT export is read with everyday priority
- 2026-12-15T16:46:07Z — the held-text sweep (U8 purge and retention) skips a version while a waiting or reading run holds it; a run that ends releases it (BR2.2, BR2.5)
- 2026-12-15T16:46:07Z — internal extraction routes are not in the public OpenAPI file, as U8's are not; they are listed in `scripts/check-isolation.ts` INTERNAL_ROUTES and each has an isolation test
- 2026-12-15T16:46:07Z — proposal `sightings.sources` show to Admins, user or group parties, and Approvers when the Approver and Admin pool reviews; a context party's owners are not looked up (marked `shortcut:` in `api/src/extraction/views.ts`)
- 2026-12-15T16:46:07Z — search gains only `placesSeen`; the sightings list is on item reads only (functional spec C1 items line)
- 2026-12-15T16:46:07Z — the e2e file creates new content by an Admin's upload rather than a Slack-shaped push: the test connector's push secret is per-process and cannot be known from outside the containers; the upload's `content.changed` reaches the same handler and waits as `not-configured`
- 2026-12-15T16:46:07Z — `/alerts` thresholds follow monitoring-design.md (underscored names, P2/P3); `extraction_stuck` fires on any `extraction_stuck_recovered_total` rise in 15 minutes

## Deviations
<!-- example: 2026-05-29T10:14:32Z — skipped the optional caching layer the stage prose suggested; the dataset is small enough that it adds risk -->
- 2026-12-15T16:46:07Z — the backlog check lives in `api/src/extraction/service.ts` (`backlogCheck`), not a separate `backlog-check.ts`; `metrics.ts` was written in Step 15 instead of Step 20 because the service records to it
- 2026-12-15T16:46:07Z — content queue names and `backfillPriority` moved to `api/src/jobs/content-queues.ts` so ingestion and extraction share them without importing each other
- 2026-12-15T16:46:07Z — added problem codes `extraction-conflict` (409) and `lease-lost` (409), statement outcome `failed`, and defer reasons `cap` and `lease`, plus internal routes `reservations`, `pause` and `renew` beyond the seven named in the contract, to carry the cap, back-off and lease designs
- 2026-12-15T16:46:07Z — `ensureQueue` in `db/src/queues.ts` now updates an existing queue when its expiry differs, so `content.changed` gets the 900 s expiry on installs that already had the queue
- 2026-12-15T16:46:07Z — the item read's strength is added inside the domain `readItem` transaction, not in the route: the module-boundary test forbids a raw `Db` in the route context
- 2026-12-15T16:46:07Z — `Citation` (U14) omits `placesSeen`; only search results carry it
- 2026-12-15T16:46:07Z — Step 19's alert test was written with the routes test but run red separately against the previous `alerts.ts` (6 failed) after the Green code existed; the red output was recorded by restoring the old file for one run
- 2026-12-15T16:46:07Z — existing tests updated for additive changes: U1 schema columns, U7 notification kinds, U8 first-sync job type, U2 isolation job list, U19 settings stub for the new status call

## Tradeoffs
<!-- example: 2026-05-29T10:14:32Z — picked TDD over BDD this run; the team is unit-first and the domain is well-understood -->
- 2026-12-15T16:46:07Z — the worker reuses U8's internal HTTP caller (`createInternalCall`) rather than a second client; the extraction client adds only its paths
- 2026-12-15T16:46:07Z — statements of one batch are decided 2 at a time (PD2) in the worker; the model pool in api still limits an organisation to 2 extraction calls
- 2026-12-15T16:46:07Z — `seesSources` does one group-membership query per read; acceptable for one proposal or item at a time

## Open questions
<!-- example: 2026-05-29T10:14:32Z — confirm the retention window with compliance before the next stage hardens the schema -->
- 2026-12-15T16:46:07Z — the end-to-end file `e2e/w-extraction.u9.test.ts` was typechecked and linted but not run here: it needs the composed stack through Caddy; CI runs it in both shapes
- 2026-12-15T16:46:07Z — one full unit run showed one file failing in setup (7 tests skipped) that did not recur in the next four runs; the file was not identified
- 2026-12-15T16:46:07Z — NFR13.7 names a gauge `extraction_stuck_runs`; the infrastructure monitoring design's counter `extraction_stuck_recovered_total` was built instead, as the brief says the infrastructure names override
