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
- 2026-12-04T09:00:00Z — `node_modules` was stale (no `@ce/connectors` link, no `@aws-sdk`), so `npm install` was run as the plan's dependency step; it changed two lines of `package-lock.json` (`@ce/connectors` "^0.1.0" to "*").
- 2026-12-04T09:00:00Z — push setup (W6) is split into api's plan/record halves (`push-service.ts`) and the worker's handlers (`push-setup-handler.ts`, `listen-handler.ts`, `credentials.ts`); the worker reaches them through internal routes `POST .../push-setup`, `PUT .../push`, `POST|DELETE .../listener` and `POST .../sync-requests` (a listener's change signal), all route class `internal`.
- 2026-12-04T09:00:00Z — a listen kind's `push_subscriptions` row gets a random, never-used token hash (the column is NOT NULL UNIQUE), so the row can hold `listener_until` without a push address existing.
- 2026-12-04T09:00:00Z — the scheduler's hourly counter clean-up also runs when the clock moved backwards, so an injected test clock never leaves it stuck.
- 2026-12-04T10:00:00Z — the address-space test makes the input a FIFO: the tool blocks opening it, `/proc/<pid>/limits` is read meanwhile, then the FIFO is fed. `extract/` gained dev-dependencies `zip` and `serde_json` to build hostile packages and read the answer.
- 2026-12-04T10:30:00Z — the Rust tests start the tool with an empty environment except `LLVM_PROFILE_FILE` when `cargo llvm-cov` sets it; without it the child's lines were not counted (43.9%). With it: 92.95% lines.
- 2026-12-04T10:30:00Z — TypeScript worker tests use a stub `ce-extract` script (unit-test instructions allow it): the real binary is a Linux build and the host is macOS.
- 2026-12-04T10:40:00Z — an upload's `sourceDocumentId` is derived from (organisation, caller, `Idempotency-Key`) before the body is read, so a repeated key finds the first upload without a new column; the entity says an upload's `externalId` is its `sourceDocumentId`.
- 2026-12-04T11:00:00Z — a citation is a C2 Source whose `url` ends `/source-documents/<id>`; no new citation field.
- 2026-12-04T11:00:00Z — macOS injects `__CF_*` variables into child processes; the extraction tool's empty-environment check ignores that prefix only.
- 2026-12-04T11:00:00Z — the worker reads an upload's task through an added internal route `GET /internal/ingestion/uploads/:id`; the task answer also carries `mediaType`, for the extraction-duration metric's label.
- 2026-12-04T11:00:00Z — a worker object-store failure is reported in the upload result as outcome `storage-error` and in a sync's finish body as `storageErrors`, so api's storage alert sees worker failures too.
- 2026-12-04T11:20:00Z — the per-kind connection gauges read each active organisation under RLS through the api pool (Tenancy's organisation list), not a new system-role SQL function: the security design names only two definer functions.
- 2026-12-04T11:20:00Z — a breaker's `closed` transition is counted when a scrape sees the open count fall; `open` is counted when the sync finish opens it.
- 2026-12-04T11:20:00Z — `queueSyncIn` returns the job id so `push.accepted` logs it; `requestSyncIn` wraps it.
- 2026-12-04T11:20:00Z — the worker has no `objects_deleted` metric: the worker deletes nothing; api's content jobs and text expiry count deletions.
- 2026-12-04T11:20:00Z — the test connector's setting is named `INGESTION_TEST_CONNECTOR` (the plan names none); `OBJECT_STORE_PUBLIC_URL` defaults to `https://files.localhost`.
- 2026-12-04T11:40:00Z — `deploy/garage-init.ts` ships in the migrate image (it has Node and runs once); `connectors/` is copied into every image's deps stage because npm workspaces need every member's `package.json`.
- 2026-12-04T11:50:00Z — deploy.yml's required-keys check is `migrate --check` (`deployMissingKeys`); it now names the four hosted object-store keys, and the migrate service receives them by name. Self-hosted needs none (the key pair comes from garage-init's file; compose refuses to start without the Garage secrets).
- 2026-12-04T11:55:00Z — worker job types are isolation-tested through each handler's first internal call with the job's own organisation; `content.changed` (no U8 consumer) through B committing on A's run.
- 2026-12-04T11:30:00Z — Step 33 Red recorded: 17 failing assertions across the new metrics, alerts and logs tests, plus `logs.u8` failing to import (`createWorkerIngestionMetrics is not a function`); Green 27 of 27.
- 2026-12-04T11:50:00Z — Step 35 Red recorded: `upgrade.u2` "names the object store keys a hosted copy is missing" got `[]` for the four keys; Green after `deployMissingKeys`.
- 2026-12-04T12:00:00Z — the end-to-end hosted shape is selected with `E2E_SHAPE=hosted`; CI's hosted run starts a Garage stand-in published on port 3900 and runs garage-init against it for the key pair.

## Deviations
<!-- example: 2026-05-29T10:14:32Z — skipped the optional caching layer the stage prose suggested; the dataset is small enough that it adds risk -->
- 2026-12-03T15:10:00Z — `content.changed` added to `JOB_TYPES` beside the plan's eight: U8 publishes it (C3) and pg-boss refuses to send to a queue `migrate` never created. A queue, not a data-model element; it also gains an isolation test.
- 2026-12-03T16:30:00Z — Step 19's health tests passed at first run: the code they cover was written in Step 17 for the sync test. No honest Red exists for them; a mutation (threshold 3 to 4) was run to show they fail when the rule is wrong, then reverted.
- 2026-12-04T11:00:00Z — `0018_ingestion.ts` was edited after its first run in this branch to add the admin activity actions U8 writes (`connection-create`, `connection-change`, `connection-remove`, `source-raw-link`); the migration has not shipped, so no new migration was added.
- 2026-12-04T11:00:00Z — a new problem code `connection-conflict` (409, account connected elsewhere or a built-in connection change) was added to `PROBLEMS` and the OpenAPI enum (C1, additive).
- 2026-12-04T11:00:00Z — existing tests edited: `routes.u1.test.ts` excludes the `connections` tag from U1's route set; `main.u1`, `worker.u1` gain object-store test settings; `health.u8` gives its second ingestion its own registry; `config.u8` uses a `without()` helper (lint); `check-isolation.u2.test.ts` lists U8's job types; `upgrade.u2.test.ts` gains the hosted object-store keys.
- 2026-12-04T11:00:00Z — process slip: one edit to `api/src/ingestion/repo.ts` was made with `perl -0pi` instead of the file tools; the result was reviewed and is covered by the repo tests.
- 2026-12-04T11:00:00Z — `connections` list view drops `externalAccountId`: the test fixture derives it from the token, so the field could echo a credential.
- 2026-12-07T09:25:00Z — the person chose "Drop pdf-extract": `extract/Cargo.toml` uses `lopdf` 0.47 with `default-features = false` (drops `chrono` and `rayon`) and `pdf.rs` uses `Document::extract_text`. Red: `a_truncated_pdf_is_damaged` answered `no-text` (lopdf rebuilds the object table and reads the missing content stream as empty). Green: a page whose `/Contents` object is missing is `damaged`. 38 Rust tests pass, 90.85% lines; `Cargo.lock` lost the PDF crates; no `deny.toml` ignore was needed.
- 2026-12-07T08:50:00Z — `vitest.config.ts`: the e2e project runs one file at a time. In the full verification run `w9.u3` deactivated the shared seeded contributor (ending its sessions) while `w-ingestion.u8` used it, so the Reader check got 401; alone it passed. No threshold or target changed.
- 2026-12-04T11:50:00Z — `.env.example`'s Garage secret commands gained `tr -d '\n'`: `set-env-key.sh` refuses the newline `openssl` prints.
- 2026-12-03T15:10:00Z — the built-in upload connection per new organisation is created by an `AFTER INSERT ON organisations` trigger (as U3's built-in types), not inside `createOrganisationRows`: the seed inserts organisations directly, and the trigger covers every path in the same transaction.

## Tradeoffs
<!-- example: 2026-05-29T10:14:32Z — picked TDD over BDD this run; the team is unit-first and the domain is well-understood -->


## Open questions
<!-- example: 2026-05-29T10:14:32Z — confirm the retention window with compliance before the next stage hardens the schema -->
- 2026-12-04T11:30:00Z — under full-suite load two older tests flaked once each and pass alone: `metrics.u2` and `limits.u2` "limits password attempts per client address". Not changed; worth a look if CI shows them.
- 2026-12-04T12:00:00Z — with Step 35 the `rust` CI job runs `cargo deny check`, so it fails on RUSTSEC-2026-0192 until the person decides the question above.
- 2026-12-07T08:50:00Z — a second advisory has appeared: RUSTSEC-2026-0543, `chrono` 0.4.45 unmaintained, through `lopdf` 0.47 (the PDF path again). Same decision as RUSTSEC-2026-0192; not ignored.
- 2026-12-07T09:25:00Z — resolved: both advisories left with `pdf-extract`. New open question: `cargo deny` now reports RUSTSEC-2026-0649 and RUSTSEC-2026-0650 in `serde_json` 1.0.154 (fixed in 1.0.157; `cargo update -p serde_json`). ce-extract only writes JSON; parsing happens in its tests. Not ignored and not updated without the person's say.
- 2026-12-07T09:40:00Z — resolved on the person's decision: `cargo update -p serde_json` (1.0.154 to 1.0.157, `Cargo.lock` only); `cargo deny check` passes in full, exit 0, no ignores.
- 2026-12-07T09:26:00Z — one U8 test run reported 1 unhandled error with 247 of 247 passing; the next two runs were clean, so the error was not captured.
- 2026-12-04T10:30:00Z — `cargo deny check` fails on advisories only: RUSTSEC-2026-0192, `ttf-parser` 0.25.1 is unmaintained (no safe upgrade), reached through `pdf-extract` 0.12.1 -> `lopdf` 0.42. Bans, licences and sources pass. Not ignored in `deny.toml` (that would relax the gate). The person chooses: accept it with a recorded ignore, or replace `pdf-extract` (a named tech-stack crate) with `lopdf`'s own text extraction.
