# Code Summary: U9 Extraction

All 26 steps of `code-generation-plan.md` are done and ticked. The work was test first (TDD): each Red step's tests were run and seen to fail before the code that makes them pass.

## What was built

- **Model pool (C5).** `complete` takes `pool: 'extraction'`. An organisation gets at most 2 extraction calls, and each one also holds a shared slot. Extraction never touches Ask's 6 slots and always leaves 2 shared slots for other callers. When the pool is full the answer is `unavailable` with reason `busy`.
- **Queues (C3).**
  - `content.backfill` handles a first sync and its continuations. It runs with priority by `changedAt`.
  - `content.changed` now carries `trigger`, and both content queues expire after 15 minutes.
  - `extraction.backlog-check` runs hourly. It is queued by the ingestion scheduler and handled in `api`.
  - `JobQueue.enqueue` takes `priority`.
  - U8's purge and retention now leave text alone while a run holds it.
  - Removing a connection also removes its sightings.
- **Data (migration `0026_extraction`).**
  - Eight organisation tables, all with row-level security: `extraction_documents`, `extraction_runs`, `read_passages`, `extraction_statements`, `sightings`, `item_strength`, `extraction_usage` and `extraction_settings`.
  - `proposals` gains `unsure` and `re_raised_from`.
  - The notification kind `extraction-waiting` is added.
- **API (`api/src/extraction/`).**
  - Code files: fingerprint, rules, repository, service, metrics, routes and views.
  - The run lifecycle: open, claim, renew, reserve, pause, batch, sight, nearby and finish.
  - Leases and the daily cap.
  - Sightings and strength.
  - The U6 apply hook (`onProposalApplied`).
  - The hourly backlog check, which re-sends stuck and unqueued runs, sends the Admin notice past 24 hours and purges old usage rows.
  - The internal routes and the Admin settings and status routes.
  - Proposal fields: `unsure`, `reRaisedFrom` and `sightings`.
  - Item fields: `placesSeen` and `sightings`.
  - Search: `placesSeen` and a capped ranking boost.
  - Five alert lines in `/alerts`.
- **Worker (`worker/src/extraction/`).**
  - The `content.changed` and `content.backfill` handler. It reads unread passages with one neighbour each side, in batches of 50.
  - A batch that times out is split, down to 5 passages.
  - Back-off timings:
    - When the model is unavailable, the run waits 1, 2, 5, then 15 minutes, without using an attempt.
    - When the pool is busy, the call is retried every 2 s for up to 30 s, then the run waits a minute.
    - An invalid model reply uses an attempt; after 3 the job is dead-lettered.
  - The lease is renewed every 30 s, and the job yields after 4 minutes.
  - At most 2 statements are worked on at once.
  - It matches each statement against existing knowledge through U14's search, then sights, joins or raises a proposal through U6 as the extraction account.
  - Logging carries ids, codes and counts only. Errors use code-only messages.
  - Pools: 2 slots for everyday content and 1 for backfill.
  - The metric `extraction_model_calls_total`.
- **Web.**
  - Proposal detail shows each source's excerpt, an "Unsure" mark, a link to the earlier rejection, and "Seen in N places".
  - The review list shows the Unsure mark.
  - The item page shows "Seen in N places".
  - The Settings AI tab gains an extraction status panel, with the daily limit form and a banner when content has waited more than a day.
- **Environment.**
  - The worker's `mem_limit` is raised to 1536m.
  - `worker/src/extraction/` is added to the U13 load paths.
  - New e2e file `e2e/w-extraction.u9.test.ts`, added to both CI invocations.
  - The isolation check lists the 10 internal routes and 8 tables.

## Files

Every changed application file is listed in `source-manifest.json`: 85 paths. The main new files:

- `api/src/extraction/{fingerprint,rules,repo,service,metrics,routes,views,index}.ts`
- `api/src/jobs/content-queues.ts`
- `db/src/migrations/0026_extraction.ts`
- `worker/src/extraction/{handler,api-client,passages,prompt,log,index}.ts`
- `web/src/screens/extraction/{parts,ExtractionPanel}.tsx`
- `e2e/w-extraction.u9.test.ts`

## Tests

The unit command is `npx vitest run --coverage.enabled=false u9.test`. Result: **15 files, 166 tests, all passed**, with the same result on five runs in a row.

| File | Tests |
|---|---|
| api/test/ai-gateway/extraction-pool.u9.test.ts | 5 |
| api/test/extraction/alerts.u9.test.ts | 6 |
| api/test/extraction/repo.u9.test.ts | 18 |
| api/test/extraction/routes.u9.test.ts | 11 |
| api/test/extraction/rules.u9.test.ts | 16 |
| api/test/extraction/schedule.u9.test.ts | 1 |
| api/test/extraction/service.u9.test.ts | 15 |
| api/test/ingestion/held-text.u9.test.ts | 7 |
| api/test/ingestion/publish-backfill.u9.test.ts | 4 |
| api/test/isolation/isolation.u9.test.ts | 23 |
| api/test/jobs/priority.u9.test.ts | 2 |
| db/test/extraction-schema.u9.test.ts | 25 |
| db/test/migrate-u9.u9.test.ts | 3 |
| web/test/screens/extraction.u9.test.tsx | 13 |
| worker/test/extraction/handler.u9.test.ts | 17 |

Other checks:

- **Regression run** of `api/`, `db/` and `worker/` (before the web steps): 234 files and 1,920 tests. The one failure was U1's schema column list, which was then updated for the two new `proposals` columns.
- **Web suite:** 15 files, 127 tests, all passed.
- **`npm run lint`:** exit 0.
- **`npm run typecheck`:** exit 0.
- **Prettier:** clean.
- **`npm run check:isolation`:** passes.
- **OpenAPI breaking-change check** (oasdiff v1.11.7 against `main`): 0 errors. The 218 warnings are all new response enum values, from the two new problem codes.

**Not run here:**

- `e2e/w-extraction.u9.test.ts` needs the composed stack behind Caddy, so it runs in CI.
- The 80% coverage floor is measured on the full suite later.

**Intermittent failure:** one earlier full unit run had one file fail during setup, with 7 tests skipped. It did not happen again, and the file was not identified.

## Changes from the plan

- **Where the backlog check lives.** It is in `service.ts` (`backlogCheck`) rather than its own file. `metrics.ts` was written in Step 15 instead of Step 20, because the service records to it.
- **Shared queue names.** The content queue names and `backfillPriority` live in `api/src/jobs/content-queues.ts`, so that ingestion and extraction share them without importing each other.
- **Additions the plan did not name**, needed to carry the cap, back-off and lease designs:
  - problem codes `extraction-conflict` and `lease-lost`
  - statement outcome `failed`
  - defer reasons `cap` and `lease`
  - internal routes `renew`, `reservations` and `pause`
- **Exports are not backfill.** A U13 export import is read as everyday content.
- **Queue expiry on existing installs.** `ensureQueue` now updates an existing queue's expiry.
- **Item strength placement.** The item's strength is added inside the domain `readItem` transaction. The route context may not hold a raw `Db` (U1's module-boundary test).
- **Search fields.** Search results carry `placesSeen` only. `Citation` leaves it out.
- **Who sees proposal sources.** Admins, user or group parties, and Approvers when the pool reviews. A context party's owners are not looked up; this is marked `shortcut:` in `views.ts`.
- **E2E source of new content.** The e2e test creates new content with an upload instead of a Slack-shaped push. The test connector's push secret cannot be known from outside the containers. The upload reaches the same handler and waits as `not-configured`.
- **Alert test recorded red late.** The Step 19 alert test's red output was recorded by running it once against the earlier `alerts.ts`, after the Green code was written: 6 failed.
- **Existing tests updated** for the additive changes:
  - U1 schema columns
  - U7 notification kinds
  - U8 first-sync job type
  - U2 isolation job list
  - U19 settings stub
  - the U9 pool test now waits for the 2 extraction slots before the shared calls start (this removes a timing race)
