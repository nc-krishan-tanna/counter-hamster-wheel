# Code Generation Plan — U13 ChatGPT projects connector

## Summary

- Builds: the `chatgpt-projects` connector, which takes ChatGPT data export zips. It checks hostile zips, parses chunk by chunk with a 20 MB cap per conversation, builds canonical conversation-day documents, and yields them from `readExport`. It also builds the U8 support that needs: the `export_imports` table (migration `0021`), upload, report and choose routes with caps taken under locks, `getRange`, the `export.scan` and `export.import` jobs in a one-slot worker pool with a heap-capped thread, the `export` sync-run trigger with renewal, the scheduler skip, clean-up, a metric, and the `load-u13` CI memory job. The Compliance API link is not built (person's choice, see below).
- Touches:
  - connector: `connectors/src/chatgpt/` (new), `connectors/src/contract.ts`, `connectors/src/registry.ts`, `connectors/src/test-fixture/index.ts`, `connectors/docs/connector-contract.md`, `connectors/package.json`, `eslint.config.js`;
  - database: `db/src/migrations/0021_export_imports.ts`, `db/src/migrate.ts`, `db/src/schema.ts`, `db/src/queues.ts`, `scripts/check-isolation.ts`;
  - api: `api/src/ingestion/` (`object-store.ts`, `export-repo.ts`, `export-routes.ts`, `connections-service.ts`, `sync-service.ts`, `repo.ts`, `wire.ts`, `internal-routes.ts`, `scheduler.ts`, `content-jobs.ts`, `routes.ts`, `index.ts`), `api/src/metrics.ts`;
  - worker: `worker/src/ingestion/` (`index.ts`, `export-handler.ts`, `export-thread.ts`, `api-client.ts`);
  - CI: `test/load/u13.load.ts`, `test/load/u13-paths.txt`, `.github/workflows/ci.yml`;
  - contract text for C1, C3 and C4.
- Tests: about 120 TypeScript tests in `*.u13.test.ts` files, plus one load file:
  - connector: day builder, zip checks on hostile zips built at test time, the conversation parser, `readExport`, registry and guards;
  - database: migration and isolation;
  - api: repository and status changes, routes, caps under concurrency, sync-run trigger and renewal, scheduler, clean-up;
  - worker: the export handler with the thread;
  - `test/load/u13.load.ts` for memory and time.

  No test calls OpenAI, and no real export is committed.
- Adds: 1 element no requirement asks for by name: the `export_imports.updated_at` column. See Assumptions.

Stories: US1.4 "Bring in ChatGPT projects": AC1.4.2 and AC1.4.3 in full. AC1.4.1 (an Enterprise workspace connected through the Compliance API) is deferred, see below.

Settings screens, the upload button, the project picker and the import report screen are U19.

Design: `../functional-design/`, `../nfr-requirements/`, `../nfr-design/`, `../infrastructure-design/`.

Methodology: TDD, per the team's Testing Contract (Red, Green, Refactor for each layer). There is no frontend layer.

## The person's decision: export upload now, Compliance API later

Checked on 2026-12-09, as the design's assumptions required.

- **OpenAI's Compliance API: only partly confirmed.**
  - OpenAI's help page and its archived cookbook confirm the outline:
    - base address `https://api.chatgpt.com/v1/compliance`;
    - `GET /workspaces/{id}/logs?limit&event_type&after`, which lists log files to download, paged with `after` = the previous answer's `last_end_time`;
    - `Authorization: Bearer <workspace-scoped Admin key>`;
    - 30 days kept.
  - What cannot be confirmed: how a conversation-message event looks, and whether it names the conversation's project. The reference that would say (`chatgpt.com/admin/api-reference`) needs an admin sign-in, and answered 403.
  - Without the project, BR3.4's fail-closed rule would import nothing.
- **What the person chose (message 6cef8e5c).** Build the export upload now. Build the Compliance API link later, once someone with an Enterprise admin login can share the message format.
- **What this changes in U13.**
  - The manifest declares no credential fields.
  - `testConnection` returns `{ externalAccountId: null }` with no request.
  - `describeScopes` and `listChanges` return nothing, with no request.
  - `fetchDocument` throws `not-supported` ('this connection imports ChatGPT export files only').
  - **Deferred** to a later unit, with the design kept as written: BR1.2 (the API branch), BR1.3, BR1.4, BR2.1 (the API branch), BR3.1, BR3.4, BR4.3, the API half of BR4.4, BR6.2's credential switch, NFR1.5, NFR5.34 and NFR5.38.
  - The C4 change to a nullable `externalAccountId` and the scheduler skip (BR6.5) are still built, because an export-only connection needs them.

Sources: [Compliance API help](https://help.openai.com/en/articles/9261474-compliance-api-for-chatgpt-enterprise-edu-and-chatgpt-for-teachers), [Compliance logs cookbook (archived)](https://developers.openai.com/cookbook/examples/chatgpt/compliance_api/logs_platform).

## Checked against current documentation (tech-stack Risks)

Checked on 2026-12-09.

- **yauzl 3.4.0 (README).**
  - `fromRandomAccessReaderPromise(reader, totalSize, options)` exists. A reader subclasses `RandomAccessReader` and implements `_readStreamForRange(start, end)`, where `end` is exclusive; streams implement `_destroy`.
  - Defaults are `autoClose: true, lazyEntries: false, validateEntrySizes: true, strictFileNames: false`. U13 sets `lazyEntries: true, strictFileNames: true, autoClose: false`.
  - Entries expose `fileName`, `compressedSize`, `uncompressedSize`, `relativeOffsetOfLocalHeader`, `compressionMethod` (only 0 and 8 are supported) and `isEncrypted()`. Zip64 is supported.
  - yauzl checks only the local header's signature and ignores the rest of it. So U13's own check 3 reads each picked local header itself, as designed.
  - Licence and whether types ship: confirmed in Step 1 from the installed `package.json` (expected MIT; `@types/yauzl` if needed).
- **stream-json 3.4.0 (llms-full).**
  - ESM only:
    - `import { parser } from 'stream-json/parser.js'`;
    - `import Assembler from 'stream-json/assembler.js'`.
  - The `packKeys`, `packStrings` and `packNumbers` options default to true. Setting them false emits only `startString`/`stringChunk`/`endString`, `startKey`/`stringChunk`/`endKey` and `startNumber`/`numberChunk`/`endNumber`.
  - `asm.consume(token)` feeds one token, and `asm.done` and `asm.current` give a finished value.
  - Not stated: whether the Assembler accepts chunk-only tokens. So U13's assembler joins chunks itself and calls `consume` with the packed tokens it builds (`keyValue`, `stringValue`, `numberValue`), which the documented default flow uses.
  - A partial value is dropped by discarding that Assembler and starting a new one for the next conversation.
  - Licence and types: confirmed in Step 1 (expected BSD-3-Clause, types included).
- **The export layout** is confirmed in Step 1 against a person's own export, read locally and never committed. Checked: `conversations.json` is a list; each conversation has `id`, `title`, `create_time`, `update_time`, `mapping`, `current_node`, and `gizmo_id` when in a project. If anything differs, the build stops and asks the person before Step 13.

## Review follow-ups carried into this plan

- **NFR design review 2, Minors.**
  - A claim-busy start is deferred, as BR6.4 says: the job is requeued with `startAfter` 60 seconds and keeps its row `importing`. It does not fail (Steps 27, 28).
  - The upload route fails that person's own `scanning` or `importing` rows that are more than 2 hours old before counting the cap, so a crashed import does not hold the cap for a day (Steps 6, 7).
  - The many-tiny-nodes fixture is in `load-u13` (Step 33).
  - The baseline is measured by `load-u13` check 2 (Step 33).
- **Infrastructure design review 2, Minors.**
  - Check 2's pass bar is `mem_limit − 576 MB`, 448 MB at 1 GB (Step 33).
  - The real-thread wiring test runs in `worker/test/ingestion/export-thread.u13.test.ts`, and Step 38 starts the built worker image and runs one import against it.
- **BR5.7 against the NFR design.** `export.import` has `retryLimit: 0` (NFR design, Memory and Run lifecycle). A failed import is final, and the person uploads again. Rerunning stays safe by content hash.

## Steps

### Setup

- [x] **Step 1. Structure and dependencies.**
  - Run `npm install yauzl@^3.4.0 stream-json@^3.4.0 -w @ce/connectors`, and `npm install -D @types/yauzl -w @ce/connectors` only if yauzl ships no types. Record each package's licence from its installed `package.json` in `code-summary.md`.
  - Create `connectors/src/chatgpt/` with `index.ts`, `manifest.ts`, `day.ts`, `export/reader.ts`, `export/zip.ts`, `export/conversations.ts` and `export/read-export.ts`. Empty exports only.
  - In `eslint.config.js`, add a block for `connectors/src/chatgpt/**` like U12's: ban the globals `fetch`, `XMLHttpRequest` and `WebSocket`, and the network modules (`node:http(s)`, `net`, `tls`, `dgram`, `undici`, `openai`). Add `node:fs` too, because the export path never touches disk (NFR5.33, BR7.2).
  - Check the export layout against a local export, as described in "Checked against current documentation".
- [x] **Step 2. Test runner readiness.**
  - Add `connectors/test/chatgpt/zip-writer.ts`, a small test-only zip writer using `node:zlib` (`deflateRawSync`, `crc32`). It writes stored and deflate entries, Zip64 records, and the hostile shapes on request:
    - wrong sizes;
    - overlapping or out-of-range local header offsets;
    - the encrypted flag;
    - duplicate names;
    - a huge entry count;
    - a 17 MB central directory.
  - Add `connectors/test/chatgpt/export-fixtures.ts`. It builds made-up conversations with a mapping tree, current node, projects, regenerated branches, images and files, and produces `conversations.json` or shards as streams.
  - Run `npx vitest run --coverage.enabled=false u13.test` and record that it runs (no U13 tests yet).

### Data model: migration 0021 (U8 change, BR6.1, NFR12.27, NFR14.7)

- [x] **Step 3. Red.** `db/test/export-imports.u13.test.ts` and an `isolation: table export_imports` test. After `0021`, `export_imports` has:
  - `id uuid primary key` (ExportImport.id);
  - `organisation_id uuid not null`;
  - `connection_id uuid not null` referencing `connections` `ON DELETE CASCADE`;
  - `uploaded_by uuid not null`;
  - `object_key text`;
  - `size_bytes bigint not null`, checked 1 to 209715200;
  - `status text not null default 'scanning'`, checked to the six statuses;
  - `projects_found jsonb`, `projects_chosen jsonb`, `counts jsonb`, `problems jsonb`;
  - `sync_run_id uuid` referencing `sync_runs` `ON DELETE SET NULL`;
  - `refused_reason text`;
  - `created_at timestamptz not null default now()`, `finished_at timestamptz`;
  - `updated_at timestamptz not null default now()` (Assumptions);
  - indexes on (`connection_id`, `status`) and (`uploaded_by`, `status`) for the open-import counts (BR5.1).

  The table has row-level security with U8's organisation policy, so organisation A neither reads nor writes B's rows. `ce_api` gets the same grants as on `sync_runs`. Removing a connection removes its imports. Record the failing output.
- [x] **Step 4. Green.**
  - `db/src/migrations/0021_export_imports.ts`, registered in `db/src/migrate.ts`.
  - `ExportImportsTable` in `db/src/schema.ts`.
  - `export_imports` in `ISOLATED_TABLES` in `scripts/check-isolation.ts`.
  - In `db/src/queues.ts`, `export.scan` and `export.import` in `JOB_TYPES`, with per-type options passed to `ensureQueue`:
    - import: expiry 9,000 seconds, retry limit 0;
    - scan: expiry 1,800 seconds, retry limit 2.

    Confirm the pg-boss option name (`expireInSeconds`) from the installed types.
- [x] **Step 5. Refactor** while green; `db/test/ingestion-schema.u8.test.ts` and the U12 migration tests stay green.

### Repository: imports and status changes (U8 change)

- [x] **Step 6. Red.** `api/test/ingestion/export-repo.u13.test.ts`:
  - `createImport(trx, { connectionId, personId, sizeBytes })`.
    - It locks the connection row `FOR UPDATE` and takes `pg_advisory_xact_lock(hashtext('export-import:' || personId))`.
    - It fails that person's own open rows older than 2 hours.
    - It counts open rows: at most 3 for the connection and 1 for the person, else it returns `cap`.
    - It inserts the row as `scanning`.
    - Two concurrent creates by one person give one row and one `cap`.
  - `moveStatus(trx, id, from[], to, fields)` updates only from an allowed status.
    - The allowed edges are `scanning` to `choosing`, `refused` or `failed`; `choosing` to `importing` or `failed`; and `importing` to `done` or `failed`.
    - A terminal row never changes: `done` from `failed` updates nothing and returns false.
    - Moving to `refused`, `done` or `failed` sets `finished_at`.
  - Reads: `listImports(connectionId)` and `getImport(id)`, organisation-scoped.
  - Stale and expired rows: `staleImports(now)` returns `scanning` or `importing` rows older than 2 hours, and `choosing` rows older than 7 days (BR5.4).
  - Problems are kept to 1,000, with an overflow count (BR5.3).
  - Record the failing output.
- [x] **Step 7. Green.** `api/src/ingestion/export-repo.ts`, inside U8's organisation-scoped transactions.
- [x] **Step 8. Refactor** while green; `repo.u8.test.ts` stays green.

### Business logic: object store range reads

- [x] **Step 9. Red.** `api/test/ingestion/object-store-range.u13.test.ts`, against the existing store test setup:
  - `getRange(key, start, length)` returns exactly those bytes.
  - A range at the end of the object is clamped by the caller and checked here: a range past the end throws.
  - `forOrganisation` refuses another organisation's key.
  - `countingStore` counts `getRange`.
  - Record the failing output.
- [x] **Step 10. Green.** `getRange` on `OrganisationStore`, on the real store (S3 `GetObject` with `Range: bytes=start-end`) and in `countingStore`.
- [x] **Step 11. Refactor** while green; `object-store.u8.test.ts` stays green.

### Business logic: the connector (BR1.1, BR4.1, BR4.2, BR5.2, BR5.3, BR7.2, NFR5.35, NFR12.25, NFR12.26)

- [x] **Step 12. Red.** `connectors/test/chatgpt/day.u13.test.ts`, the day builder (BR4.1, BR4.2):
  - It walks the current branch only.
  - Times are whole seconds in UTC, and the day is the UTC date.
  - Root and system nodes are skipped silently. A user or assistant message without a time is dropped as `bad-time`.
  - Messages are ordered by time, then id, as `User:` and `ChatGPT:` lines. Images become `[image]` and files `[file: <name>]`.
  - Line endings become LF, trailing spaces are trimmed, text is NFC, and control characters other than tab and newline are dropped.
  - Over 5,000,000 characters, the text is cut and ends with `[cut]`.
  - Document fields:
    - `externalId` `conv:<id>:<day>`;
    - the title, or 'Untitled conversation (<day>)';
    - `url`;
    - `sourceTimestamp` = the day's latest message;
    - kind `transcript`;
    - `scopeId` `project:<id>`.
  - The same conversation always gives the same text and hash.
  - Record the failing output.
- [x] **Step 13. Green.** `day.ts`.
- [x] **Step 14. Refactor** while green.
- [x] **Step 15. Red.** `connectors/test/chatgpt/zip.u13.test.ts`, the zip checks in order (NFR5.35, BR5.2, BR7.2):
  - **Refused, each with its reason:**
    - not a zip;
    - 100,001 entries;
    - a 17 MB central directory;
    - a directory outside the file;
    - no `conversations.json`;
    - 1,001 shards;
    - a duplicate `conversations.json`;
    - an encrypted entry;
    - method 12;
    - a picked entry pointing past the end of the file;
    - two picked entries overlapping;
    - a bomb past 100 × max(stored, 1 MB);
    - a header understating sizes;
    - 2 GB across shards (built as a stream).
  - **Ignored:** `../conversations.json`, `CONVERSATIONS.JSON` and a nested zip.
  - **Accepted:** a Zip64 export within limits, and a sharded export read in name order.
  - **The reader** (`export/reader.ts`):
    - a 1 MB window serves reads inside it with no fetch;
    - other reads fetch `max(length, 1 MB)`, clamped to the end;
    - a 200 MB fixture takes at most 1,250 fetches per pass, counted by a recording fake;
    - a read over 8 MB is refused.
  - Record the failing output.
- [x] **Step 16. Green.** `export/reader.ts` (window cache over `read(offset, length)`, and a `RandomAccessReader` subclass for yauzl) and `export/zip.ts`.
- [x] **Step 17. Refactor** while green.
- [x] **Step 18. Red.** `connectors/test/chatgpt/conversations.u13.test.ts` (NFR12.26, BR5.3):
  - The parser runs with packing off.
  - U13's assembler builds each top-level conversation from chunks.
  - A 25 MB conversation, and one holding a single 200 MB string (streamed), are skipped as `too-large` without being held: the test checks the largest buffer U13 keeps, through a test hook.
  - Then parsing goes on with the next conversation.
  - A file that is not an array is refused '<file> is not a list of conversations'.
  - Problems:
    - `missing-id`;
    - `missing-messages` (no mapping, or no current node);
    - `unreadable-message`, where the rest of the conversation is kept;
    - `empty`.
  - Record the failing output.
- [x] **Step 19. Green.** `export/conversations.ts`.
- [x] **Step 20. Refactor** while green.
- [x] **Step 21. Red.** `connectors/test/chatgpt/read-export.u13.test.ts`, `registry.u13.test.ts` and `guards.u13.test.ts`.
  - **`readExport` scan mode.** It yields `ProjectFound` entries with counts: the `gizmo_id` starting `g-p-` gives `project:<id>`, and the label falls back to 'Project ' plus the last 8 characters. At most 500 are yielded. No project conversations gives a refusal (BR2.2).
  - **`readExport` import mode.**
    - It yields documents only for chosen projects.
    - Other conversations are counted as `outsideProjects` and never yielded (BR3.2, NFR6.12).
    - A conversation with a missing or malformed project field counts as outside.
    - No deletion is ever yielded (BR3.3).
  - **The manifest (BR1.1, as decided).**
    - Kind `chatgpt-projects`, 'ChatGPT projects', contract 1, scope kind `project`.
    - No credential fields; `pushMode: 'none'`.
    - `exportImport`: 'ChatGPT data export (.zip)', `application/zip`, 209715200.
  - **The other operations.** `testConnection` gives null with no request; `describeScopes` and `listChanges` give nothing with no request; `fetchDocument` gives `not-supported`.
  - **Registry.** U8's start-up contract check accepts the kind and refuses a kind declaring `exportImport` without `readExport`.
  - **Guards.**
    - Every operation passes with `globalThis.fetch` throwing, and a `ctx.fetch` that records nothing.
    - ESLint rejects a planted global `fetch`, `node:fs` and an `openai` import.
    - Planted-marker leak test: a marker in titles and messages appears in no error or problem reason; titles appear only in the problem `title` field (NFR6.11).
  - Record the failing output.
- [x] **Step 22. Green.**
  - `export/read-export.ts`, `manifest.ts` and `index.ts`; register in `connectors/src/registry.ts`.
  - `connectors/src/contract.ts`:
    - optional `exportImport` on the manifest;
    - optional `readExport` with its entry types (`ProjectFound`, `Document` = a `FetchedDocument` plus `scopeId`, `Problem`);
    - `testConnection` returning `{ externalAccountId: string | null }`;
    - the start-up check for `exportImport` without `readExport`.
  - Update the `test-fixture` connector for the nullable account.
- [x] **Step 23. Refactor** while green; `check.u8.test.ts`, `registry.u8.test.ts` and the U11 and U12 contract tests stay green.

### API: routes, connections, sync runs, scheduler, clean-up (U8 changes, BR5.1, BR5.4, BR5.5, BR6.1 to BR6.5)

- [x] **Step 24. Red.** `api/test/ingestion/exports.u13.test.ts`, `connections-null.u13.test.ts` and `export-runs.u13.test.ts`, using U8's test server and the `test-fixture` kind with `exportImport`.
  - **`POST /connections/{id}/exports`** (multipart, `Idempotency-Key`):
    - 202 `{ exportImportId, status: 'scanning' }`, with the zip stored under `exports/<org>/<id>.zip` and `export.scan` queued only after the stream ends;
    - 403 for a Reader;
    - 409 for a connection that is not an export kind or not active;
    - 409 'finish or wait for the open import first' at the caps;
    - 413 past 200 MB, with the multipart upload aborted, nothing left in the store and the row `failed`;
    - 422 for a file that does not start with a zip signature;
    - a broken stream leaves the row `failed` and no object.
  - **`GET /connections/{id}/exports` and `GET /exports/{id}`:** status, projects, counts, problems and refused reason, never text; 404 to anyone but the uploader or an Admin (BR5.5).
  - **`PUT /exports/{id}/projects`:**
    - only from `choosing`;
    - 422 for a scope not found, or more than 100;
    - the chosen projects join the connection's scopes (BR6.3);
    - the status moves to `importing`, and `export.import` is queued;
    - 404 to others, and 404 once the uploader has become a Reader (BR2.2).
  - **Connections (BR6.2):** a connection whose `testConnection` gives null skips the one-account check, and two organisations can each have an export-only connection.
  - **Sync runs (BR6.4):**
    - `start` with trigger `export` skips the breaker and answers `busy` when the claim is held;
    - `POST /internal/ingestion/sync-runs/{id}/renew` extends `sync_running_until` to now plus 10 minutes, or answers 409 on a lost claim;
    - `finish` for an export run writes counts and problems to the import and leaves `health`, `lastSyncAt` and `lastError` unchanged.
  - **Scheduler (BR6.5):** a connection whose kind has `exportImport` and whose account is null is never queued, and Sync now answers 409 'this connection imports export files only'.
  - **Clean-up (BR5.4):**
    - `source.orphan-cleanup` deletes `exports/` objects with no open import, and keeps those of open imports;
    - it moves stale rows to `failed` through `moveStatus`;
    - a `choosing` row untouched for 7 days becomes `failed` 'no projects were chosen within 7 days';
    - the zip of a row reaching `refused`, `done` or `failed` is deleted and `object_key` cleared.
  - **Isolation tests** (NFR14.7): organisation B against A for the four routes, the renew route and both job types.
  - Record the failing output.
- [x] **Step 25. Green.**
  - `api/src/ingestion/export-routes.ts`, using `@fastify/multipart` as `upload-routes.ts` does, with a byte counter, and registered in `routes.ts` and `index.ts`.
  - `connections-service.ts`: the null account.
  - `sync-service.ts`, `repo.ts` and `wire.ts`: the `export` trigger, the breaker exemption with the skip reason, `renewRun`, and the finish without health.
  - `internal-routes.ts`:
    - renew;
    - the export status routes the worker needs: scan result, import counts and problems, and fail;
    - each with the worker credential and `X-Organisation-Id`.
  - `scheduler.ts`: the skip.
  - `content-jobs.ts`: `exports/` in the orphan clean-up, stale and expired rows, and deleting the zip on finish.
  - `api/src/metrics.ts`: no change; the counter lives in the worker (Step 28).
- [x] **Step 26. Refactor** while green; the U8 `routes`, `upload`, `scheduler`, `push` and `health` tests and the U10 to U12 tests stay green.

### Worker: export jobs, thread, memory (NFR4.15, NFR10.12, NFR13.13)

- [x] **Step 27. Red.** `worker/test/ingestion/export-handler.u13.test.ts` and `export-thread.u13.test.ts`, against a fake api client and a store fake.
  - **`runExport(port)` in-process,** over a `MessageChannel`:
    - read requests are answered with transferred bytes;
    - a page is posted and the next one waits for `ack`;
    - a page closes at 100 documents, 10 MB of text, or 30 MB of serialised JSON;
    - a document over 30 MB serialised becomes `too-large`.
  - **The handler, scan mode:** `scanning` moves to `choosing` with the projects found, or to `refused` with the reason; a retried scan that finds the row moved on stops.
  - **The handler, import mode:**
    - it starts an `export` run;
    - `busy` requeues with `startAfter` 60 seconds;
    - pages go through `pageCheck` and `pageCommit`;
    - renewal runs every 2 minutes on fake timers;
    - a lost claim (409) stops the thread and fails the import;
    - no progress for 10 minutes stops the thread with 'the import stopped making progress';
    - `finish` and `done` are called, and the zip is deleted;
    - the timer and thread are cleared in `finally`, checked by an open-handles assertion.
  - **Main-thread read checks:** non-integer, negative, zero, over 8 MB or past-the-end reads stop the thread and fail the import with 'the export could not be read'. The key comes only from the row.
  - **Running out of memory:** a thread given a tiny heap in the test fails the import with 'the export needs more memory than an import may use', and the worker carries on with the next job.
  - **One real `Worker`** started from `export-thread.ts` completes a small import (the wiring).
  - **The metric:** `ingestion_export_imports_total{result}` counts once per terminal status, and not when `moveStatus` returns false.
  - **The pool:** `workerIngestion` returns a fourth pool `{ 'export.scan', 'export.import' }` with 1 slot.
  - Record the failing output.
- [x] **Step 28. Green.**
  - `worker/src/ingestion/export-thread.ts`: the thin entry plus `runExport`, with the `resourceLimits` 176 and 16 MB set by the handler.
  - `export-handler.ts`.
  - `api-client.ts`: the export start, renew, status, page and finish calls.
  - The pool in `index.ts`.
  - The metric in `worker/src/metrics.ts`.
- [x] **Step 29. Refactor** while green; the U8 `sync-handler` and `upload-handler` tests stay green.

### Integration across api and worker

- [x] **Step 30. Red.** `api/test/ingestion/export-flow.u13.test.ts`, with the real api test server, database and worker handlers in-process. One synthetic export runs through upload, scan, choose, import and done.
  - The documents are stored with the project scopes, and `content.changed` is published.
  - Importing the same export again gives all `unchanged` (BR5.6).
  - A newer export with an edited day gives one new version and keeps a conversation missing from it (BR3.3, BR5.6).
  - An import while a fixture sync holds the claim is deferred, then completes.
  - Record the failing output.
- [x] **Step 31. Green.** Fix what the flow shows, without changing a limit.
- [x] **Step 32. Refactor** while green.

### CI memory job (NFR4.15)

- [x] **Step 33. Load test.**
  - `test/load/u13.load.ts` starts `worker/src/main.ts` as a child process with test settings, a store fake and the fixture kind, and samples its RSS every 100 ms.
  - **Check 1:** an import alone stays within 256 MB over the start, for:
    - a 200 MB export of 20,000 conversations, with one 19 MB conversation and one 19 MB conversation of tiny nodes;
    - a 25 MB conversation, which is skipped;
    - a page of control characters.

    It finishes within 30 minutes.
  - **Check 2:** with four fixture syncs and the 200 MB import running, the peak stays at most `mem_limit − 576 MB`, with `mem_limit` read from `compose.yaml`.
  - Fixtures are built as streams to a temporary folder the test creates and removes.
  - Add `test/load/u13-paths.txt`.
- [x] **Step 34. CI job.** Add a `load-u13` job to `.github/workflows/ci.yml`, a copy of `load-u3` with its own path list, command and `timeout-minutes: 75`.
- [x] **Step 35. Run it locally** once. Record the two peaks and the time in `code-summary.md`. If check 2 fails, apply the infrastructure design's fallback: `mem_limit: 1280m` in `compose.yaml`, and U8's note in `deploy/README.md`.

### Finish

- [x] **Step 36. Configuration and documentation.**
  - No new environment variable or container.
  - Regenerate `connectors/docs/connector-contract.md` with `npm run docs -w @ce/connectors`.
  - Add the C4 changes (`exportImport`, `readExport`, nullable `externalAccountId`), the C1 routes and the C3 job types to `inception/contract-design/contract-summary.md`.
  - Add the runbook line to `deploy/README.md`: "an export job (256 MB) may run beside each extraction".
  - Record U19's setup facts in `code-summary.md`:
    - where the export lives in ChatGPT (Settings > Data controls > Export);
    - only project conversations are imported;
    - conversations over 20 MB are skipped;
    - the upload limit is 200 MB;
    - the import report;
    - the Enterprise link is not yet available.
- [x] **Step 37. Confirm the build-time facts** (above) with the fixtures. Any that cannot be settled goes back to the person before Step 38.
- [x] **Step 38. Checks.**
  - Run the unit-scoped commands in `unit-test-instructions.md`, plus `npm run lint`, `npm run typecheck`, `npm run format:check`, `npm run check:connector-docs` and `npm run check:isolation`.
  - Build the worker image, start it with `docker compose up -d --wait`, and run one small import against it (the real thread in the built image).
  - Write `code-summary.md`, `source-manifest.json` and `traceability.json`, covering every BR, AC and NFR id of this Unit, with the deferred ones marked as deferred by the person's decision.

## Story and rule traceability

| Story / AC | Rules | Steps |
|---|---|---|
| AC1.4.1 connect an Enterprise workspace through the Compliance API | BR1.2 (API branch), BR1.3, BR1.4, BR2.1, BR3.1, BR3.4, BR4.3, BR4.4 | Deferred (person's decision); export-only connect in 21, 22, 24 |
| AC1.4.2 upload an export, choose projects, conversations appear | BR1.1, BR2.2, BR2.3, BR3.2, BR3.3, BR4.1, BR4.2, BR5.1, BR5.2, BR5.6, BR6.1 to BR6.5 | 3 to 31 |
| AC1.4.3 a bad file or conversation is reported, not imported | BR5.2, BR5.3, BR5.4, BR5.5, BR5.7, BR7.2 | 6, 7, 15 to 22, 24, 25, 27, 28 |
| NFR4.15, NFR10.12, NFR13.13 memory, lifecycle and metric | | 27, 28, 33 to 35 |
| NFR5.35 to NFR5.37, NFR6.11, NFR6.12, NFR14.7 safety and isolation | BR7.2 | 3, 4, 15 to 25 |

## Assumptions

- **`export_imports.updated_at`** (Step 3). Nothing upstream names it. The stale-import rule (2 hours in `scanning` or `importing`) and the 7-day choosing window (BR5.4) are timed from the last status change, not from `created_at`: an import chosen on day 6 must not be failed an hour later. `moveStatus` sets it.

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
