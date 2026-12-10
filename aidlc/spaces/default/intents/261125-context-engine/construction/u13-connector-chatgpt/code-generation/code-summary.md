# Code summary: U13 ChatGPT projects connector

## What was built

- **The ChatGPT projects connector** (`connectors/src/chatgpt/`, kind `chatgpt-projects`, project scopes, no push, export upload only), registered in `connectors/src/registry.ts`. It reads an uploaded ChatGPT data export by range only (`ExportFile.read`), never from disk and never with a request:
  - `export/reader.ts`: a 1 MB read window for yauzl's random-access reader; reads over 8 MB are refused.
  - `export/zip.ts`: its own end-of-directory and Zip64 checks (at most 100,000 entries, a 16 MB directory), then yauzl's listing; picks `conversations.json` or `conversations-NNN.json` (at most 1,000), refuses duplicates, encryption and methods other than stored and deflate, checks each picked local header's range and overlaps, and counts inflated bytes (100 × max(compressed, 1 MB) per entry, 2 GB in all).
  - `export/conversations.ts`: stream-json's token parser with packing off, joined into packed tokens for stream-json's `Assembler`, one conversation at a time; a conversation over 20 MiB is dropped token by token and reported `too-large` with its id, title and project only.
  - `day.ts`: one document per conversation per UTC day, from the current branch only, canonical text with control characters dropped; problems `missing-id`, `missing-messages`, `unreadable-message`, `bad-time`, `empty`.
  - `export/read-export.ts`: scan mode yields the projects found (from `gizmo_id` `g-p-…`; anything else is outside projects, fail closed) and a summary; import mode yields the chosen projects' days and problems, then a summary.
  - `index.ts`: `testConnection` answers `{ externalAccountId: null }`, `describeScopes` and `listChanges` answer nothing, `fetchDocument` throws `not-supported`.
  - ESLint bans network globals, network modules, `openai` and `node:fs` in `connectors/src/chatgpt/**`.
- **C4 changes:** optional `exportImport` in the manifest, the optional `readExport` operation, `ExportFile`, `ExportRefusedError`, `ExportEntry`, and a nullable `externalAccountId`. The start-up check refuses `exportImport` without `readExport`. Docs regenerated.
- **U8 changes:**
  - Migration `0021_export_imports` (table, checks, cascade, row-level security, `ce_api` grants, the `export` trigger) and the queue options for `export.scan` (30 min, 2 retries) and `export.import` (2 h 30 min, no retry).
  - `export-repo.ts` (caps under the connection lock and a per-person advisory lock, one status-change function, stale and choosing windows), `export-service.ts`, `export-routes.ts` (upload, list, report, choose) and four internal routes; `getRange` in the object store.
  - Sync runs: the `export` trigger (breaker exempt, linked to its import, renewed on each page and by `renew`), a finish that moves the import and deletes the zip without touching health; the scheduler and Sync now skip export-only connections; the orphan clean-up keeps open imports' zips, fails stale and expired imports and deletes leftover zips.
  - Worker: `export-thread.ts` (`runExport`, pages of at most 100 documents, 10 MB of text or 30 MB of JSON, one in flight) and `export-handler.ts` (reads checked and answered from the row's key, renewal every 2 minutes, a 10-minute watchdog, out-of-memory as a failed import, `resourceLimits` 176/16 MB), a fourth one-slot pool, and `ingestion_export_imports_total{result}`.
- **CI and deploy:** `test/load/u13.load.ts` with `u13-preload.ts` and `u13-paths.txt`, the `load-u13` job (75 minutes), `compose.yaml` worker `mem_limit: 1280m` (fallback, see below), and the sizing note in `deploy/README.md`. Contract summary updated for C1, C3 and C4.

## Files

See `source-manifest.json`.

## Libraries (Step 1)

| Package | Version (pinned) | Licence |
|---|---|---|
| yauzl | 3.4.0 | MIT |
| @types/yauzl (dev) | 3.4.0 | MIT |
| stream-json | 3.9.0 | BSD-3-Clause |
| stream-chain (with stream-json) | 4.4.2 | BSD-3-Clause |

stream-json 3.9.0's parser is at `stream-json/core/parser.js` (not `stream-json/parser.js` as the plan read for 3.4.0); its `Assembler` takes packed tokens only, so U13 packs them itself, as planned.

## No real export was available (Step 1)

No local ChatGPT export was available to check the layout. The build relies on the documented layout (`conversations.json` as a list; `id`, `title`, `create_time`, `update_time`, `mapping`, `current_node`, and `gizmo_id` for project conversations), with made-up fixtures only. Nothing from a real export was read or committed. A first real export should be checked against this before release.

## Red steps (failing output recorded)

| Step | Failing output |
|---|---|
| 3 | 6 of 6 failed: "expected '0020_push_changes' to be '0021_export_imports'", no columns, job types missing |
| 6 | Cannot find module `export-repo.ts` |
| 9 | 4 failed: "objectKeys.export is not a function" |
| 12 | 7 failed: "conversationDays is not a function" |
| 15 | 19 failed: "openExport is not a function" |
| 18 | 6 failed: "readConversations is not async iterable" |
| 21 | 3 files failed: "createChatGptConnector is not a function" |
| 24 | 25 failed, 1 passed (exports, export runs, null account); isolation: 1 failed (`isolation: job export.import`), 10 passed because the routes did not exist (404). The null-account create and switch tests passed at Red, because Step 22's contract change forced that fix early |
| 27 | 2 files failed: "Cannot find module '../../src/ingestion/export-handler.ts'" and "…/export-thread.ts" |
| 30 | 1 failed, 2 passed: the flow already worked (Steps 25 and 28 built it); the failure was the test's own empty `list('')` prefix, then an assertion that expected health `ok` where BR6.4 keeps it untouched (`waiting-first-sync`); both test errors were fixed |

## Test commands and results (Step 38)

Docker for testcontainers needs `PATH="$HOME/.docker/bin:$PATH"` in this shell.

| Command | Result |
|---|---|
| `npx vitest run --coverage.enabled=false u13.test` | 16 files, 132 tests passed |
| unit command 3 (U8 to U12 regression) | 40 files: 319 passed, 2 failed by timeout (U12's two "600 pushes a minute" tests, 30 s limit) while the machine was loaded; both pass when run alone (12 of 12) |
| full suite with coverage | 237 files: 1,826 passed, 2 failed (the same two U12 timeouts under the full parallel run; they pass alone). Lines 95% overall, no threshold error; `export-repo.ts` 100%, `export-routes.ts` 96%, `connectors/src/chatgpt` 100%, `chatgpt/export` 98%, `export-thread.ts` 97% |
| `npm run lint` | clean |
| `npm run typecheck` | clean |
| `npm run format:check` | clean |
| `npm run check:connector-docs` | "connector contract documentation is up to date" |
| `npm run check:isolation` | "Every route, MCP tool, job type and listed table has an isolation test." |

## Step 35: load-u13 run locally (macOS, Docker Desktop)

| Measure | Result | Target |
|---|---|---|
| Check 1: RSS before the job | 158 MB | |
| Check 1: peak RSS | 451 MB | |
| Check 1: peak over the start | **292 MB** (CI on Linux: 322 MB) | at most 384 MB (raised from 256 MB by the person on 2026-12-10): met |
| Check 1: import time | 5.3 minutes (20,000 conversations, 19,999 days imported, 1 skipped `too-large`) | at most 30 minutes: met |
| Check 2: absolute peak with four syncs (80 sync runs) | **512 MB** | at most `mem_limit − 576 MB`: 448 MB at 1 GB, **missed**; 704 MB at 1280 MB, met |
| Check 2: import time | 9.1 minutes | |

- **Check 2 fallback applied**, as the infrastructure design says: `mem_limit: 1280m` for the worker in `compose.yaml`, and the sizing note in `deploy/README.md`. The test reads the limit from `compose.yaml`, so check 2's bar is now 704 MB.
- **Check 1 missed the 256 MB target** (292 MB). The person chose to raise the import's budget to 320 MB (2026-12-10); CI on Linux then measured 322 MB (check 2 there: 570 MB against 704 MB), and the person raised it to 384 MB, which fits the worker's 1,280 MB beside one extraction. `EXPORT_SHARE_MB` in `test/load/u13.load.ts` and `deploy/README.md` now say 384 MB. The 19 MB conversations and the millions-of-tiny-nodes conversation both imported without running out of memory.
- Measured on macOS with `ps` RSS; CI runs on Linux with `/proc`, which may read differently.
- The test uses Garage (testcontainers) as the local object store instead of a hand-written S3 fake, and a small Host-rewriting proxy so the worker process reaches the in-process api as `api`.

## Step 37: build-time facts

- yauzl 3.4.0 and stream-json 3.9.0 behave as the plan's checks say (the Zip64, random-access reader, `validateEntrySizes` and packed-token Assembler paths are covered by the passing fixtures). One finding: a stored entry with the encrypted flag must have `compressedSize = size + 12` or yauzl reports a size mismatch first; the encryption test uses deflate.
- The export layout could not be checked against a real export (none available); see above.

## Setup facts for U19's help (Step 36)

1. In ChatGPT: Settings > Data controls > Export data. OpenAI emails a link to a `.zip`; upload that file as it is.
2. Only conversations inside ChatGPT projects are imported. Other conversations and custom GPT chats are counted as "outside projects" and never stored.
3. After upload the file is scanned, and the uploader chooses which of the export's projects to import (at most 100). Projects are named "Project" plus the last 8 characters of their id, because an export does not name them.
4. The upload limit is 200 MB. A conversation over 20 MB is skipped and listed as `too-large`.
5. The import report (uploader and Admins only) shows the status, counts (conversations, imported, unchanged, skipped, outside projects) and up to 1,000 problems with the conversation id, title and reason, never message text. A refused or failed import shows a plain reason.
6. Importing a newer export updates changed days and never removes anything.
7. One open import per person and three per connection; an import may wait while the connection syncs.
8. The Enterprise (Compliance API) link is not yet available.

## Deviations and things to know

- Shell edits against the brief: one `sed -i` pinning versions in `connectors/package.json` (Step 1). `npx prettier --write`, `npm run docs` and `npm install` were run as the project's own commands.
- Export objects are stored at `<org>/exports/<id>.zip` (the store requires keys to start with the organisation), not `exports/<org>/<id>.zip`.
- `export_imports.uploaded_by` is `text`, as every user reference (Better Auth ids are not uuids).
- yauzl runs with `decodeStrings: false`; names are read as latin1 bytes.
- The null-account handling in `connections-service.ts` was made at Step 22 (the contract type change forced it).
- The metric is counted in the worker when api reports a terminal move; imports failed by the daily clean-up are not counted.
- `scripts/test/check-isolation.u2.test.ts` (U2's list of job types) gained the two export jobs, found by the full-suite run.
- The upload route has no early 413 from `content-length`; the stream is cut at `maxBytes`. Abandoned multipart uploads are not cleaned up separately.

## After the code review (2026-12-10)

- Fixed the review's Major: a message time beyond the last date JavaScript can hold (for example `1e14`) made `toISOString()` throw and failed the whole import. `day.ts` now treats it as `bad-time`, so only that message is dropped; new test in `day.u13.test.ts` (Red: `RangeError: Invalid time value`, then green; 47 connector tests pass).
- The review's seven Minors (choose race, the 2-hour stale window against `choosing` rows, `updated_at` not touched during import, transient api errors failing an import, zip-check scope, scalar counting in the 20 MB cap, abandoned multipart uploads) are carried into Build and Test.

## Deferred and open

- **Deferred by the person's decision:** the Compliance API path: AC1.4.1, BR1.2 (API branch), BR1.3, BR1.4, BR2.1, BR3.1, BR3.4, BR4.3, BR4.4, NFR1.5, NFR5.34, NFR5.38, NFR12.24.
- **Settled by the person:** load-u13 check 1 now allows 384 MB (292 MB measured on macOS, 322 MB on CI).
- **Not done:** Step 38's run of one import against the built image under `docker compose up`. The local `.env` lacks `AI_KEY_ENCRYPTION_KEYS`, `GARAGE_ADMIN_TOKEN` and `GARAGE_RPC_SECRET`, so Compose will not start, and those are the person's secrets to set. The real thread is covered by the real-`Worker` test and by load-u13, which runs `worker/src/main.ts`.
