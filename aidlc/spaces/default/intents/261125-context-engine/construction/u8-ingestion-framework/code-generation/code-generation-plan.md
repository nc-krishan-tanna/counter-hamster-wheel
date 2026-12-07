# Code Generation Plan — U8 ingestion framework

## Summary

- Builds: the connector contract and registry (`@ce/connectors`, with a test connector and generated docs); connections with scopes, health, the per-kind breaker and Sync now; event-first syncing (push intake, scheduler, run guard, worker sync, listeners); uploads with the Rust extraction tool `ce-extract`; source documents in an S3-compatible store under the sensitive-content policy, with purge, retention and clean-up; Garage in Compose and the `files.` download site
- Touches: `db/src/migrations/0018_ingestion.ts`, `db/src/queues.ts`, `connectors/` (new workspace), `extract/` (new Rust crate) and a root `Cargo.toml`, `api/src/ingestion/`, `api/src/jobs/runner.ts`, `api/src/notifications/`, `api/src/settings/`, `api/src/access/rate-limits.ts`, `api/src/main.ts`, `api/src/app.ts`, `api/src/config.ts`, `api/src/metrics.ts`, `api/src/alerts.ts`, `api/openapi/v1.yaml`, `worker/src/ingestion/`, `worker/src/main.ts`, `worker/src/config.ts`, `worker/Dockerfile`, `compose.yaml`, `compose.hosted.yaml`, `deploy/` (Caddy, `garage.toml`, `garage-init`, README), `.github/workflows/ci.yml`, `deploy.yml`, `eslint.config.js`, `scripts/check-isolation.ts`, `e2e/`, contract C1, C3, C4 text
- Tests: about 150 TypeScript tests in `*.u8.test.ts` files (schema, repositories, contract and registry, sync, run guard, push, upload, storage, policy jobs, health and breaker, routes, isolation) and about 25 Rust tests in `extract/`, plus one end-to-end check
- Adds: 1 data-model element no requirement asks for, `connector_kinds.built_in`; see Assumptions

Stories: US1.5 "Upload a document" (AC1.5.1 to AC1.5.3), US1.8 "Add a new kind of connection" (AC1.8.1 to AC1.8.3), US1.9 "See connection health" (AC1.9.1 to AC1.9.3), and U8's share of US6.5 "Control sensitive content" (AC6.5.1 to AC6.5.3). The Settings screens, the map banner and the real connectors are U19, U18 and U10 to U13. Design: `../functional-design/`, `../nfr-requirements/`, `../nfr-design/`, `../infrastructure-design/`. Methodology: TDD, per the team's Testing Contract (Red, Green, Refactor for each layer, TypeScript and Rust alike). No frontend layer.

## Review follow-ups carried into this plan

Open findings from the design reviews, settled here (each in the step named):

- **Upload is not a registry connector** (functional design, Major): `upload` is a built-in kind, with `connector_kinds.built_in = true` and no registry entry, so BR1.2 never checks it. The scheduler, push setup, Sync now and the sync handler skip connections of a built-in kind (Steps 4, 16, 22).
- **Upload text key** (functional design, Minor): `api` generates the `sourceDocumentId` before streaming. Keys are deterministic: `<org>/uploads/<id>` for the file, `<org>/docs/<id>/1/text` for its text (Steps 25, 26).
- **Removal order** (functional design, Minor): `source.remove-content` first queues `connection.push-setup` with `remove`, which unsubscribes with the credentials still present. Only that job's completion (the internal push route with `removed: true`) lets `api` delete the credentials and content (Step 28).
- **All-skipped rule** (functional design, Minor): it applies only when at least 3 documents were fetched in the sync (Step 20).
- **Deferring a busy sync** (NFR design, Minor): the shared runner gains a `DeferError`. A handler throws it, and the runner calls `queue.defer` instead of `complete` or `fail` (Steps 13, 14).
- **Garage container** (infrastructure design, Major):
  - `deploy/garage.toml` is mounted read-only; its secrets come from `GARAGE_RPC_SECRET` and `GARAGE_ADMIN_TOKEN`.
  - The health check is the exec-form `["CMD", "/garage", "status"]`, which needs no shell.
  - `garage-init` runs the `migrate` image (which has Node) with `deploy/garage-init.ts`, calling Garage's admin HTTP API.
  - `credentials.json` is written as uid 1000 (the `node` user), mode 0400 (Step 31).
- **Worker memory** (infrastructure design, Major): `INGESTION_UPLOAD_CONCURRENCY` defaults to 1, not 2. One 512 MB extraction plus Node fits in the 1 GB `mem_limit`. U20 may raise both together (Step 30).
- **Infrastructure Minors**:
  - A separate `FILES_SITE_ADDRESS` setting (default `files.localhost`) replaces `files.{$SITE_ADDRESS}`, and `OBJECT_STORE_PUBLIC_URL` includes any non-default port.
  - The worker reports storage errors through the finish and upload-result routes, so the `api` alert sees them.
  - `compose.hosted.yaml` uses `!override` to drop the `garage_init` mount and the credentials file; when the file setting is unset, the key pair is used.
  - `cargo-llvm-cov` and `cargo-deny` are installed at pinned versions with `taiki-e/install-action`.
  - The hosted-shape end-to-end run checks a presigned link against a Garage stand-in (Steps 31 to 34).

## Steps

### Setup

- [x] **Step 1. Structure.**
  - Create `connectors/` as a workspace package `@ce/connectors`: `src/contract.ts` (types and zod schemas), `src/registry.ts`, `src/check.ts`, `src/test-fixture/`, `src/docs.ts`, `docs/connector-contract.md`.
  - Create `api/src/ingestion/` (its `index.ts` exports only the route plugins, the internal routes, `createIngestion`, the scheduler, the job handlers and `purgeRawContent`) and `worker/src/ingestion/`.
  - Create `extract/` as a Rust binary crate `ce-extract`, with a root `Cargo.toml` workspace (`members = ["extract"]`), `rust-toolchain.toml` (pinned stable), `extract/deny.toml`; commit `Cargo.lock`.
  - Add `connectors` to the npm workspaces.
  - Dependencies: `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`, `@aws-sdk/lib-storage` (api, worker); `@fastify/multipart`, `file-type` (api). Rust crates: `lopdf`, `pdf-extract`, `zip`, `quick-xml`, `calamine`, `serde_json`, `rlimit`.
  - In `eslint.config.js`: `connectors/**` may not import `@ce/db`, `pg`, `kysely`, the API client, `@ce/db/ai-key-seal` or logger modules, nor use the global `fetch`; `worker/src/ingestion/**` may not import `@ce/db`, `pg` or `kysely`; `api/src/ingestion/**` imports notifications only through its index (security design, BR1.4, BR7.4).
- [x] **Step 2. Test runner readiness.**
  - Run `npx vitest run --coverage.enabled=false u8.test` and record that it runs (no U8 tests yet).
  - Run `cargo test -p ce-extract` on the empty crate.
  - Add `test/fixtures/u8/` (small PDF, DOCX, PPTX, XLSX, TXT and MD files, an empty file, a password-protected PDF, a truncated DOCX, a zip-bomb DOCX, a scanned-image PDF) and `api/test/ingestion/fixture.ts`. The fixture starts a Garage testcontainer (`dxflrs/garage:v2.1.0`) with a bucket and key, beside the existing PostgreSQL fixture.

### Data model and database behaviour

- [x] **Step 3. Red.** `db/test/ingestion-schema.u8.test.ts`:
  - The organisation-scoped tables exist with row-level security, and organisation B cannot read or write A's rows as `ce_api`. `ce_worker` has no grant on them.
  - `connections` refuses an unknown `state`, `health` or `failure_kind`, and refuses two connections that are not removed with the same `kind_id` and `external_account_id`, even across organisations (unique partial index). `ingestion_account_taken` answers true across organisations and false for a removed one, and only `ce_api` may call it.
  - `source_documents` refuses a second (`connection_id`, `external_id`). `source_document_versions` refuses a second (`source_document_id`, `version_number`) or (`source_document_id`, `content_hash`).
  - `push_subscriptions.token_hash` is unique. `ingestion_push_target` returns only the organisation, connection and kind for a hash, and nothing for an unknown hash.
  - `connector_kinds` and `connector_kind_breakers` have no RLS; `ce_api` may select, insert and update them.
  - The U7 notification checks accept `connection-failed`, `connection-recovered` and `upload-unreadable`, and the subject types `connection` and `source-document`.
  - Record the failing output.
- [x] **Step 4. Green.** `db/src/migrations/0018_ingestion.ts`, named elements (`../functional-design/entities.md` and the NFR designs):
  - `connector_kinds` (ConnectorKind, BR1.1, BR1.2): `kind_id` (text primary key), `display_name`, `contract_version` (integer), `status` (check `available`, `refused`), `refused_reason` (nullable text), `scope_kinds` (text[]), `credential_fields` (jsonb), `push_mode` (check `none`, `webhook`, `listen`), `built_in` (boolean, default false; see Assumptions), `registered_at`.
  - `connections` (Connection, BR2.x, BR3.x, BR4.x):
    - identity and ownership: `connection_id` (uuid primary key), `organisation_id`, `kind_id` (references `connector_kinds`), `display_name`, `external_account_id` (nullable text);
    - credentials and scope: `sealed_credentials` (nullable jsonb: the sealed value, the entity's `credentialRef`, security design), `scopes` (jsonb list of `{scopeId, kind, label}`, at most 500);
    - Admin state: `state` (check `active`, `disabled`, `removed`);
    - health: `health` (check `waiting-first-sync`, `ok`, `retrying`, `failed`), `failure_kind` (nullable, check `access`, `passing`, `connector-unavailable`), `last_error_code` and `last_error_message` (nullable; the entity's `lastError`), `consecutive_failures` (integer, default 0), `failed_since`, `last_sync_at`, `last_attempt_at`, `next_check_at`;
    - sync position: `cursor` (nullable text, at most 4,000);
    - push and the run guard: `push_active` (boolean), `sync_pending`, `sync_trigger`, `sync_running_until`, `push_setup_pending`, `push_setup_requested_at` (the run guard, scalability design);
    - audit: `created_by`, `created_at`, `removed_at`.
    - Indexes: unique (`kind_id`, `external_account_id`) where `state <> 'removed' and external_account_id is not null` (BR2.3); partial (`organisation_id`, `next_check_at`) where `state = 'active'` (performance design).
  - `push_subscriptions` (PushSubscription, BR3.2, BR3.3): `connection_id` (primary key, references `connections`), `organisation_id`, `token_hash` (text, unique; security design), `provider_subscription_id`, `sealed_secret` (nullable jsonb), `expires_at`, `last_push_at`, `listener_until` (scalability design NFR4.11).
  - `source_documents` (SourceDocument, BR3.6, BR3.7, BR5.x, BR6.2):
    - identity and source: `source_document_id` (uuid primary key), `organisation_id`, `connection_id`, `external_id`, `scope_id`;
    - metadata: `kind` (check `document`, `message`, `transcript`, `export`), `title`, `url`, `author`, `source_timestamp`;
    - status: `status` (check `processing`, `active`, `unreadable`, `deleted-at-source`), `unreadable_reason` (nullable, check `empty`, `no-text`, `password-protected`, `damaged`, `too-much-text`, `unsupported-type`), `deleted_at_source_at`;
    - content pointers: `current_version`, `current_content_hash`, `media_type`, `byte_size`;
    - uploads: `uploaded_by`, `upload_object_ref`;
    - times: `first_seen_at`, `last_seen_at`.
    - Unique (`connection_id`, `external_id`).
  - `source_document_versions` (SourceDocumentVersion, BR3.6, BR6.1): `source_document_id`, `organisation_id`, `version_number`, `content_hash`, `text_ref`, `text_expires_at`, `raw_content_ref`, `excerpt_index` (jsonb list of `{start, end, hash}`), `text_length` (check 1 to 5,000,000), `changed_at`, `stored_at`, `released_at` (the release by U9, W12). Primary key (`source_document_id`, `version_number`); unique (`source_document_id`, `content_hash`); partial index on `text_expires_at` where `text_ref is not null`.
  - `sync_runs` (SyncRun, BR4.1, BR7.3): `sync_run_id`, `organisation_id`, `connection_id`, `trigger` (check `scheduled`, `push`, `sync-now`, `first-run`, `continuation`), `started_at`, `finished_at`, `outcome` (check `ok`, `partial`, `failed`), `documents_seen`, `documents_changed`, `documents_skipped`, `error_code`. Index (`organisation_id`, `started_at`) for the 30-day clean-up.
  - `connector_kind_breakers` (reliability design): `kind_id` (primary key), `open_until`.
  - `organisation_only` row-level security on the five organisation tables, with `ce_api` grants following `0017_notifications_freshness.ts`. The `ingestion_push_target(text)` and `ingestion_account_taken(text, text)` functions are `SECURITY DEFINER` with `EXECUTE` for `ce_api` only (security design).
  - The `notifications.kind` and `subject_type` checks and `notification_preferences.kind` check are widened with the three new kinds and two subject types (functional spec, U7 Notify changes).
  - The built-in `upload` row in `connector_kinds`. An `upload` connection is inserted for every existing organisation, and Tenancy creates one with each new organisation in the same transaction (functional design: built-in upload connection).
  - `db/src/queues.ts`: add `connection.sync`, `connection.push-setup`, `connection.listen`, `upload.process`, `source.remove-content`, `source.purge-raw`, `source.retention` and `source.orphan-cleanup` to `JOB_TYPES`.
  - `db/src/reseal-ai-keys.ts`: also re-seals `connections.sealed_credentials` and `push_subscriptions.sealed_secret` (NFR5.3).
- [x] **Step 5. Refactor** with the tests green.

### Repository and object store

- [x] **Step 6. Red.**
  - `api/test/ingestion/repo.u8.test.ts`:
    - connections are created, listed (with health computed in SQL and `failingOverAnHour`), updated and marked removed;
    - `requestSync` flips `sync_pending` once and returns whether to enqueue; the run start claims `sync_running_until` only when free and clears `sync_pending`; finish clears it;
    - page check returns `unchanged` or `store` for each external id; page commit writes documents, versions and the cursor together, and a repeated commit of the same page writes nothing new;
    - the scheduler query returns due active connections of non-built-in kinds whose kind's breaker is closed;
    - versions with expired text and versions older than a retention period are found in batches of 200.
  - `api/test/ingestion/object-store.u8.test.ts`, against Garage:
    - put, get, delete and delete-many work, and deleting a missing key counts as deleted;
    - a presigned GET works through the public client and expires;
    - list by prefix returns only that organisation's keys;
    - a key not starting with the current organisation id is refused before any call;
    - a store that is unreachable fails with `storage-unavailable` after 2 retries within the 30-second limit.
- [x] **Step 7. Green.** `api/src/ingestion/repo.ts` (Kysely, parameters only, inside `withOrganisation`) and `api/src/ingestion/object-store.ts` (`ObjectStore` on `@aws-sdk/client-s3`, path-style, region from settings, a second public client for presigning; re-exported for the worker through `@ce/api`).
- [x] **Step 8. Refactor.**

### Business logic: contract, registry and connector calls

- [x] **Step 9. Red.** `connectors/test/check.u8.test.ts` (BR1.1, BR1.2, AC1.8.2):
  - A valid entry passes. Each of these is refused with a plain reason: a missing or malformed `kindId`, a duplicate `kindId`, an unsupported `contractVersion`, each missing required operation, `webhook` without its four operations, `listen` without `listen`, and invalid `scopeKinds` or `credentialFields`.
  - A `FetchedDocument` missing `externalId`, with non-string text, with a bad date, with an unknown kind, or with text over 5,000,000 characters fails the schema.
  - `connectors/test/registry.u8.test.ts`: the registry lists `test-fixture` only when the test flag is set. `connectors/test/docs.u8.test.ts`: the generated docs list every operation, field and error code (AC1.8.3).
- [x] **Step 10. Green.**
  - `connectors/src/contract.ts`: C4 with the additive manifest and push operations, a `fetch` and a timeout signal in every call context.
  - `connectors/src/check.ts`, `connectors/src/registry.ts`, `connectors/src/docs.ts`, and `npm run check:connector-docs` (in the root `package.json`).
  - `connectors/src/test-fixture/`: an in-memory connector with scripted pages, documents, errors, hangs and push verification, used by U8's tests only.
- [x] **Step 11. Red: connector fetch wrapper.** `api/test/ingestion/connector-fetch.u8.test.ts` (security design, NFR5.9):
  - an `http:` URL is refused before any request;
  - a private address is refused by the guard;
  - `maxBytes` is 1 MB for listings and 25 MB + 1 byte for `fetchDocument`, and a larger body ends as `oversize`;
  - a redirect is not followed;
  - the call's timeout aborts it.
- [x] **Step 12. Green.** `api/src/ingestion/connector-fetch.ts`, wrapping U4's `createGuardedFetch`.

### Business logic: run guard, runner and sync

- [x] **Step 13. Red: runner defer.** `api/test/jobs/runner-defer.u8.test.ts`: a handler that throws `DeferError(until, reason)` makes the runner call `queue.defer` and neither `complete` nor `fail`, and the job runs again after `until` with its attempt count unchanged. Existing runner tests stay green.
- [x] **Step 14. Green.** `DeferError` and its branch in `api/src/jobs/runner.ts` (shared with the worker through its re-export; an owned change to U1's runner, interface unchanged).
- [x] **Step 15. Red: normalising and hashing.** `api/test/ingestion/content-hash.u8.test.ts` (BR3.6):
  - CRLF and LF give one hash, as do NFC and NFD forms of the same text, trailing spaces, and three blank lines against two;
  - different words give different hashes;
  - the paragraph index has correct offsets and hashes, including for emoji and right-to-left text;
  - empty text after normalising is reported as empty.
- [x] **Step 16. Red: the sync.** `worker/test/ingestion/sync.u8.test.ts`, with the test connector, the real `api` internal routes on a test server, PostgreSQL and Garage (W4, BR2.4, BR3.4 to BR3.9, BR4.1, BR6.1, AC1.8.1):
  - **Basics.** A first sync stores every document in scope, writes text objects, and queues one `content.changed` per document with key `sourceDocumentId:contentHash`. A second sync with no change writes nothing and queues nothing. An edited document gets version 2 and one job. A title-only change updates metadata and queues nothing.
  - **Scope.** A document outside the chosen scopes is ignored. With no scopes chosen, nothing is stored and the sync succeeds. A deletion marks the document `deleted-at-source` and keeps its versions; reappearing makes it active again.
  - **Bad documents.** A contract-breaking document, an empty one and one over 25 MB are each skipped and counted while the rest are stored (outcome `partial`).
  - **Sensitive-content policy.** Under `discard-raw-keep-excerpt` no raw object is written and text expiry is set. A policy switched to discard between check and commit drops the raw object.
  - **Run bounds.** With a limit of 3 documents, the sync stops, saves the cursor and queues a continuation that finishes the listing with nothing stored twice. A worker killed between object writes and commit leaves only orphans, and the rerun stores each document once.
  - **Credentials.** The worker opens the sealed credentials with the connection's binding, and a value copied from another connection fails to open.
  - **Skipping.** A suspended organisation, a disabled or removed connection, a built-in kind and an open breaker each make the start route answer `skip`, and the job completes.
  - **Overlap.** A second job while a run is active gets `busy`, is deferred 30 seconds, and runs afterwards. A push during a run produces exactly one follow-up run.
  - **Failure.** A hanging connector is cut off at its timeout and recorded `timeout`. The sync job never fails in the queue: the next check is the retry.
- [x] **Step 17. Green.**
  - `api/src/ingestion/content-hash.ts` (shared with the worker).
  - `api/src/ingestion/sync-service.ts`: `requestSync`, the start, page-check, page-commit and finish services, BR4.1 and the breaker.
  - `api/src/ingestion/internal-routes.ts`: the `/internal/ingestion/*` routes, internal class, worker credential.
  - `worker/src/ingestion/sync-handler.ts`.
  - `worker/src/ingestion/api-client.ts`: calls the internal routes with `X-Organisation-Id`.
- [x] **Step 18. Refactor.**

### Business logic: health, breaker, notifications

- [x] **Step 19. Red.** `api/test/ingestion/health.u8.test.ts` (BR4.1 to BR4.5, AC1.9.1, AC1.9.2, Q2, Q3):
  - **Failing.** An access failure fails the connection at once. Three passing failures in a row fail it; two leave it `retrying`. Rate-limited syncs count, and `nextCheckAt` honours `retry-after`. A sync where at least 3 documents were fetched and all were skipped counts as a passing failure; one or two skipped do not.
  - **Recovering.** One success returns the connection to `ok` and sets `lastSyncAt`.
  - **Notifications.** The change to `failed` notifies every active Admin once (`connection-failed`), and recovery notifies once (`connection-recovered`); a repeated failure the same day notifies no one again.
  - **Isolation.** One failing connection leaves a healthy one syncing on time (AC1.9.1).
  - **Breaker.** 20 passing failures of one kind across organisations within the current and previous windows open the kind's breaker for 5 minutes. While open, its syncs are skipped without counting, and the connection list shows `providerUnavailable`. Sync now ignores it. After `open_until`, syncs run again.
  - **Unavailable kind.** A refused kind fails its active connections with `connector-unavailable`.
- [x] **Step 20. Green.**
  - `api/src/ingestion/health.ts` and `api/src/ingestion/breaker.ts`.
  - New rate-limit rules in `api/src/access/rate-limits.ts`: `connectorPushIp`, `connectorPushToken` and `connectorKindFailures`.
  - `api/src/notifications/` accepts the new kinds and subjects (existence checks for a connection or source document in the current organisation), with email on by default and switchable per kind. Recipients: Admins, and the uploader for `upload-unreadable`. Titles are read at display time.
- [x] **Step 21. Red: scheduler and push setup.**
  - `api/test/ingestion/scheduler.u8.test.ts` (W5, NFR4.8):
    - an injected clock queues due connections only, every 2 minutes without push and every 15 minutes with push;
    - two timers ticking together queue one job;
    - built-in kinds and connections failed for access are skipped;
    - push setup is queued when push is missing, or expires within 24 hours and was not requested in the last hour;
    - expired text is deleted;
    - the daily jobs are queued once per organisation per date;
    - the hourly counter clean-up deletes old windows only.
  - `worker/test/ingestion/push-setup.u8.test.ts` (W6):
    - **Webhooks.** A webhook kind subscribes with `<public address>/v1/connector-push/<token>` and records the subscription. Without a public address, or on `*.localhost`, it does not subscribe and push stays off. A subscribe failure leaves health untouched.
    - **Listeners.** A listen kind runs a 9-minute stretch, which a second job for the same connection is refused.
    - **Removal.** `remove` unsubscribes while the credentials still exist, then reports `removed: true`.
- [x] **Step 22. Green.** `api/src/ingestion/scheduler.ts` (a 60-second timer started and stopped with the runners), `worker/src/ingestion/push-setup-handler.ts` and `worker/src/ingestion/listen-handler.ts`.

### Business logic: uploads and extraction (Rust and TypeScript)

- [x] **Step 23. Red: `ce-extract`.** `extract/tests/extract.rs` (BR5.3, NFR5.8, Q2):
  - Each fixture type yields its text.
  - The empty file gives `empty`, the scanned PDF `no-text`, the password-protected PDF `password-protected`, the truncated DOCX `damaged`, and the zip bomb `damaged` without exceeding the limits.
  - Text over 5,000,000 characters gives `too-much-text`. A path outside the scratch folder and a symlinked entry are refused.
  - The output is one JSON line. The process sets its address-space limit before opening the file.
- [x] **Step 24. Green.** `extract/src/main.rs`, `extract/src/{pdf,ooxml,xlsx,text,limits}.rs`; `extract/deny.toml` bans networking crates.
- [x] **Step 25. Red: uploads.**
  - `api/test/ingestion/upload.u8.test.ts` (W8, BR5.1, BR5.2, BR5.4, BR5.5, AC1.5.1 to AC1.5.3):
    - **Refusals.** A Reader is refused with 403 before the body is read. Each allowed type is accepted with 202, a source document in `processing`, and `upload.process` queued. An empty file is refused. A 25 MB + 1 byte file is refused and its partial object removed. A renamed `.exe` is refused with the allowed types named.
    - **Idempotency.** The same `Idempotency-Key` returns the first upload.
    - **Status visibility.** The uploader and an Admin see the status; another Contributor gets 404.
    - **Store down.** An unreachable store answers 503 and stores nothing.
  - `worker/test/ingestion/upload-process.u8.test.ts`:
    - **Outcome.** A PDF becomes `active` with version 1 and one `content.changed`. An unreadable file becomes `unreadable` with its reason, its file is deleted, and the uploader is notified (`upload-unreadable`).
    - **Policy.** Under discard the file is deleted after text is stored; under keep it becomes the raw reference.
    - **Robustness.** The tool is spawned with an empty environment and a scratch folder that is gone afterwards. It is killed at 60 seconds.
- [x] **Step 26. Green.** `api/src/ingestion/upload-routes.ts` (with `@fastify/multipart` and `file-type`, and the id generated before streaming), `api/src/ingestion/upload-service.ts`, and `worker/src/ingestion/upload-handler.ts` (spawns `ce-extract`).

### Business logic: sensitive content, removal and clean-up

- [x] **Step 27. Red.** `api/test/ingestion/content-policy.u8.test.ts` (BR2.7, BR6.1 to BR6.4, AC6.5.1, AC6.5.2):
  - **Who sees what.** An Admin gets text and a raw link. A Contributor who can see an item citing the document gets metadata only, and 403 for raw. A Contributor who cannot see one gets 404, and the uploader sees their own upload.
  - **Download links.** The raw link downloads through the public client for 5 minutes, and each link is in the admin activity log.
  - **Switching to discard.** Without `existingRawContent` the change is refused with 422. With `delete`, `source.purge-raw` leaves only unreleased text younger than 7 days. With `keep`, nothing is deleted.
  - **Retention.** Raw and text older than the organisation's retention period are deleted.
  - **Release.** `releaseText` under discard deletes the text, and under keep only marks it released.
  - **Orphans.** The orphan clean-up deletes unreferenced objects older than a day, keeps `upload_object_ref` objects, and resets a connection's cursor when a referenced synced object is missing.
  - **Removing a connection.** It unsubscribes first, then deletes credentials, secret, text and raw objects in batches, keeps titles, links and paragraph indexes, and resumes after a crash.
  - Each job is idempotent.
- [x] **Step 28. Green.** `api/src/ingestion/content-jobs.ts` (the four `source.*` handlers on `api`'s job runner), `api/src/ingestion/source-documents.ts` (the reads and raw links, W9), and `purgeRawContent` called from U2's settings route (`api/src/settings/`), which now requires `existingRawContent` when switching to discard.
- [x] **Step 29. Refactor** the business logic with all tests green.

### API / endpoint

- [x] **Step 30. Red.**
  - `api/test/ingestion/routes.u8.test.ts` (NFR5.1, NFR5.2, NFR5.5 to NFR5.7, AC1.9.1 to AC1.9.3):
    - **Authentication and roles.** No credential gives 401 on every route except the push route. Connection routes refuse non-Admins with 403.
    - **Creating a connection.** It tests credentials first, so a failed test stores nothing and answers 422 with the reason. An account connected to another organisation gets 409.
    - **Scopes.** Scopes outside `describeScopes` get 422.
    - **Built-in upload connection.** Disabling or removing it gets 409.
    - **Responses.** No response holds a credential value. Sync now on a disabled connection gets 409.
    - **Health in the list.** `GET /connections` shows health, last good sync, the error, `failingOverAnHour` and the banner names.
    - **Bodies and internal routes.** Unknown body fields get 422. The internal routes are refused on the public address and with a user's session.
  - `api/test/ingestion/push.u8.test.ts` (W7, NFR5.6):
    - **Valid push.** It queues one sync and answers within 2 seconds.
    - **Invalid push.** A bad signature gets 401. Unknown, disabled, removed and suspended tokens all get 202 with the same body and write no per-token counter. Over 600 a minute per address, or 60 per token, gets 429. A body over 1 MB gets 413.
    - **Handshake and logs.** The challenge handshake is answered, and the body appears in no log.
  - `api/test/isolation/isolation.u8.test.ts`: organisation B never reads, syncs, uploads to, downloads from, removes or is notified about A's connections and documents, including through every new job type and the object-store prefix.
  - `worker/test/ingestion/config.u8.test.ts`: a missing object-store setting stops start-up naming the key. The credentials file is read when set; otherwise the key pair is used. `INGESTION_UPLOAD_CONCURRENCY` defaults to 1.
- [x] **Step 31. Green.**
  - `api/src/ingestion/routes.ts`: the connections, uploads and source-documents routes, and the push route, registered from `app.ts` with U2's route classes and principal hooks.
  - `api/openapi/v1.yaml`, tag `connections`, spec first (C1).
  - `api/src/config.ts` and `worker/src/config.ts`: object-store, `OBJECT_STORE_CREDENTIALS_FILE`, `FILES_SITE_ADDRESS` and `INGESTION_*` settings.
  - `worker/src/main.ts`: separate runners per type with `batchSize: 1` (4 sync, 1 upload, 4 listener, plus the existing runner).
  - `api/src/main.ts`: the `source.*` runner and the scheduler.
- [x] **Step 32. Refactor** the API with all tests green.

### Observability

- [x] **Step 33. Red then Green.**
  - `api/test/ingestion/metrics.u8.test.ts` and `worker/test/ingestion/metrics.u8.test.ts`: each metric in `observability-design.md` moves on its event, with labels from the fixed sets only.
  - `api/test/alerts.u8.test.ts`: `ingestion_storage_errors P2`, `ingestion_breaker_open P2` and `ingestion_push_rejections P3` lines read `ok` and `firing` as specified, and worker-reported storage errors count.
  - `api/test/ingestion/logs.u8.test.ts` (AC6.5.3, NFR6.1): a full sync, a failed sync, an upload, an unreadable upload and a dead-lettered job of documents containing a planted marker produce no log line, metric or dead letter containing it.
  - Then the metrics in `api/src/metrics.ts`, `worker/src/metrics.ts` and `api/src/ingestion/log.ts` (the allow-list logger), and the lines in `api/src/alerts.ts`.

### Environment, build and deploy

- [x] **Step 34. Containers and Caddy.**
  - `worker/Dockerfile`: a first stage `FROM rust:<pinned>-bookworm AS extract` building `ce-extract --release`; the final stage copies only `/usr/local/bin/ce-extract` and keeps `USER node`.
  - `compose.yaml`:
    - `garage` (`dxflrs/garage:v2.1.0`): `deploy/garage.toml` read-only, `GARAGE_RPC_SECRET` and `GARAGE_ADMIN_TOKEN`, the `garage_data` volume, health check `["CMD", "/garage", "status"]`, `mem_limit: 256m`, private network only.
    - `garage-init`: the `migrate` image running `node deploy/garage-init.ts`, which applies the layout, bucket and key through the admin API and writes `/run/garage-init/credentials.json` as uid 1000, mode 0400; idempotent.
    - `api` and `worker`: mount `garage_init` read-only and depend on `garage-init` completing.
    - `worker`: gains `AI_KEY_ENCRYPTION_KEYS`, the object-store settings, and `mem_limit: 1g`.
  - `compose.hosted.yaml`: `garage` and `garage-init` behind the `selfhosted` profile; `!override` removes the `garage_init` mount and `OBJECT_STORE_CREDENTIALS_FILE` for `api` and `worker`.
  - `deploy/Caddyfile`: a `{$FILES_SITE_ADDRESS:files.localhost}` site allowing `GET` and `HEAD` with `X-Amz-Signature` only, proxied to `garage:3900` with `Host` kept, and 403 otherwise. The hosted Caddyfile is unchanged.
- [x] **Step 35. CI, deploy and docs.**
  - `.github/workflows/ci.yml`:
    - the `rust` job gains `cargo llvm-cov --fail-under-lines 80` and `cargo deny check`, installed with `taiki-e/install-action` at pinned versions;
    - `checks` gains `npm run check:connector-docs`;
    - `end-to-end` gains generated Garage secrets.
  - `.github/workflows/deploy.yml`: the required-keys check covers the new `api` and `worker` keys.
  - `deploy/README.md`:
    - self-hosted: the `files.` DNS record, `set-env-key.sh` for the Garage secrets, and backing up and restoring `garage_data` with the database;
    - hosted: the Supabase Storage keys and the known limit that hosted files are not backed up;
    - upgrade notes.
  - Add `connections`, `push_subscriptions`, `source_documents`, `source_document_versions` and `sync_runs` to `ISOLATED_TABLES`, and the new routes and job types to the lists in `scripts/check-isolation.ts`.
- [x] **Step 36. End to end.** `e2e/w-ingestion.u8.test.ts`:
  - **Self-hosted shape.** An Admin uploads a small PDF, it becomes an active source document, and a `content.changed` job is queued. The Admin's raw link downloads through `files.localhost`; an unsigned request there gets 403. A Reader's upload is refused. A test connection fails with an expired token and shows as failed while another keeps syncing (with the test flag on).
  - **Hosted shape.** A presigned link against a Garage stand-in published on the CI network works.

### Documentation and traceability

- [x] **Step 37.** Write `code-summary.md`, `traceability.json` and `source-manifest.json`. Update `inception/contract-design/contract-summary.md` with the additive changes, as U4, U5 and U7 did:
  - C1: the `connections` tag routes and the internal ingestion routes.
  - C3: the eight job types, `connection.sync`'s `trigger`, the run guard, and the runner's `DeferError`.
  - C4: the manifest, the push operations, the deletion changes, the call context with `fetch` and timeout, the registry shared by `api` and `worker`, and `upload` as a built-in kind.
  - C7: the three new Notify kinds.
  - The generated `connectors/docs/connector-contract.md`.

## Assumptions

- `connector_kinds.built_in` (Step 4): marks kinds that U8 handles itself (today only `upload`), so the start-up contract check, the scheduler, push and Sync now skip them. Nothing upstream names it; the functional design review found that `upload` cannot satisfy the connector contract it was listed under.

## Story to step traceability

| Acceptance criterion | Steps |
|---|---|
| AC1.5.1 PDF or Word upload appears as a source and extraction runs | 3, 4, 23, 24, 25, 26, 36 |
| AC1.5.2 Empty or unreadable file: told why | 23, 24, 25, 26 |
| AC1.5.3 Reader's upload refused | 25, 26, 30, 31, 36 |
| AC1.8.1 A contract-following connection flows into extraction with no core change | 9, 10, 15, 16, 17 |
| AC1.8.2 A contract-breaking connection refused with a clear reason | 9, 10, 19, 20 |
| AC1.8.3 The contract documentation lists what a connection supplies | 9, 10, 35 |
| AC1.9.1 A failed connection shows its error and last good sync; others keep syncing | 16, 17, 19, 20, 30, 31, 36 |
| AC1.9.2 Healthy connections show last sync time | 19, 20, 30, 31 |
| AC1.9.3 Failed over an hour: named for the banner | 19, 20, 30, 31 |
| AC6.5.1 Contributor sees excerpt, not raw content | 27, 28 |
| AC6.5.2 Discard keeps only excerpt and link | 16, 17, 27, 28 |
| AC6.5.3 Logs hold no content | 33 |

## Sources

- `../functional-design/` (entities, rules, functional spec), `../nfr-requirements/`, `../nfr-design/`, `../infrastructure-design/`, and their open review findings.
- `inception/contract-design/contract-summary.md` (C1, C3, C4, C7), `inception/units-generation/unit-of-work.md` (U8), `inception/user-stories/stories.md` (US1.5, US1.8, US1.9, US6.5), `inception/requirements-analysis/requirements.md`.
- The team's Testing Contract (TDD, 80% line coverage, TypeScript and Rust, CI).

## Testing Contract

```json
{
  "version": 1,
  "methodology": "tdd",
  "source": "team",
  "ordering": "For each testable layer, write a failing test first, then write the smallest code that makes it pass, then refactor with the tests green before moving on.",
  "scope": "mvp",
  "test_strategy": "standard",
  "project_type": "greenfield",
  "applicable_notes": [
    {
      "layer": "org",
      "text": "We treat tests as a first-class deliverable in every Bolt. The specific\nmethodology (TDD, BDD, ATDD, or classic test-after) is affirmed at\npractices-discovery and recorded in `team.md` under this heading with explicit\n`Methodology` and `Ordering` fields; Code Generation resolves those fields\nindependently from coverage, tooling, and scope notes.\n\nWhen no posture has been affirmed, our default per scope is:\n- **Methodology**: test-after\n- **Ordering**: implement each applicable testable layer, then write and run\n  that layer's tests.\n- `mvp`, `enterprise`, `feature`, `infra` add an 80% line-coverage\n  floor and CI execution before merge.\n- `bugfix`, `security-patch` add a targeted regression for the specific\n  bug/vulnerability and require the existing suite to remain green.\n- `express` uses the Minimal strategy: requirement-driven unit tests (one per\n  requirement, with a happy-path floor per component); existing tests remain\n  green.\n- `poc`, `refactor`, `workshop`, `classic` add no extra new-test floor and require the\n  existing suite to remain green.\n\nThe active `Test Strategy` still applies in every scope and determines test\nvolume/types. Scope floors are additive; they never reduce or replace the\nselected strategy.\n\nBuild and Test verifies defined coverage floors and affirmed quality targets;\nthey may not be weakened to make a step pass.\n\nAffirm a stricter posture in `team.md` if the team commits to one."
    },
    {
      "layer": "team",
      "text": "We write tests first. For every piece of work, the failing test comes before\nthe code that makes it pass.\n\n- **Methodology**: tdd\n- **Methodology evidence**: The team chose \"tests first (TDD): write the test,\n  then the code that passes it\" in the practices interview (Q3) and confirmed\n  it in the summary.\n- **Ordering**: For each testable layer, write a failing test first, then write\n  the smallest code that makes it pass, then refactor with the tests green\n  before moving on.\n- **Coverage floor**: at least 80% line coverage.\n- **CI**: the tests run in CI on every change; a failing test blocks the merge.\n- **Languages**: the rules apply equally to TypeScript and Rust code.\n- **Not allowed**: tests that pass whatever the code does.\n- **Tooling (suggestion only, not yet chosen)**: Vitest for TypeScript and\n  `cargo test` for Rust; the final choice is made with the tech stack."
    }
  ],
  "obligations": {
    "strategy": "standard",
    "strategy_volume": [
      "Five to eight tests per component.",
      "Unit tests plus integration tests for key boundaries.",
      "Add E2E, performance, or security tests when requirements demand them."
    ],
    "scope_floor": [
      "Meet an 80% line-coverage floor.",
      "Run the selected tests in CI before merge."
    ],
    "combination_rule": "Apply every selected-strategy obligation and every scope-floor obligation; neither replaces the other, and a targeted scope regression may add the narrowest necessary test type beyond the strategy default."
  },
  "plan_profile": {
    "methodology": "tdd",
    "runner_step": "Bootstrap the minimal test runner/configuration and record the exact unit-scoped command.",
    "runner_ready_before_first_test": true,
    "testable_layers": [
      "Data model / database behavior",
      "Repository / data access",
      "Business logic",
      "API / endpoint",
      "Frontend behavior"
    ],
    "steps": [
      "Project structure and production configuration skeleton.",
      "Bootstrap the minimal test runner/configuration and record the exact unit-scoped command.",
      "Data model / database behavior - Red: write the failing tests and record the failing command output.",
      "Data model / database behavior - Green: implement only enough behavior to pass.",
      "Data model / database behavior - Refactor: improve the implementation while tests stay green.",
      "Repository / data access - Red: write the failing tests and record the failing command output.",
      "Repository / data access - Green: implement only enough behavior to pass.",
      "Repository / data access - Refactor: improve the implementation while tests stay green.",
      "Business logic - Red: write the failing tests and record the failing command output.",
      "Business logic - Green: implement only enough behavior to pass.",
      "Business logic - Refactor: improve the implementation while tests stay green.",
      "API / endpoint - Red: write the failing tests and record the failing command output.",
      "API / endpoint - Green: implement only enough behavior to pass.",
      "API / endpoint - Refactor: improve the implementation while tests stay green.",
      "Frontend behavior - Red: write the failing tests and record the failing command output.",
      "Frontend behavior - Green: implement only enough behavior to pass.",
      "Frontend behavior - Refactor: improve the implementation while tests stay green.",
      "Environment/build configuration.",
      "Documentation and traceability."
    ]
  },
  "input_sha256": "sha256:4232200055261e476dfc540400b6618e7b87dc3265c0b469380d0545ccd3cfdb",
  "contract_sha256": "sha256:fb0bd51ccf810376990d1c04c1e9d9aaadfab99ac6a76ee650436c1e4ba5d355"
}
```
