# Security Design — U13 ChatGPT projects connector

How U13 meets its NFRs. Requirements are in `../nfr-requirements/security-requirements.md` and `../nfr-requirements/tech-stack-decisions.md`; rules (BRx.y) are in `../functional-design/rules.md`. U13 is a library run by `worker`, plus additive U8 changes in `api` and `worker`.

The person chose in `nfr-design-questions.md` (Q1 C) to keep the worker at 1 GB and let imports run beside document extraction, with a smaller import: a conversation over **20 MB** is skipped as too large (was 50 MB), and an import uses at most **256 MB**. BR5.3, NFR5.35, NFR12.26 and NFR4.15 were updated to match.

## Layers

```mermaid
flowchart TB
  subgraph api[api container]
    R[export routes: upload, list, report, choose] --> OS[(object store exports/)]
    R --> T[(export_imports table, RLS)]
    RN[renew route] --> T
  end
  subgraph worker[worker container, 1 GB]
    UP[upload pool: 1 slot<br/>upload.process] --> X[extraction process, 512 MB]
    EP[export pool: 1 slot<br/>export.scan, export.import] --> TH[export thread<br/>heap 176 + 16 MB]
    EP -->|getRange| OS
    TH -->|readExport| C[connectors/src/chatgpt]
    SP[sync pool: 4 slots<br/>connection.sync] --> C
    C -->|ctx.fetch GET| OA[OpenAI Compliance API]
  end
```

Text fallback:
- `api` holds the export routes, the `export_imports` table and the run renew route.
- `worker` gets a new export pool with one slot, beside the existing upload and sync pools. Its jobs run the connector's `readExport` in a worker thread with a capped heap. The job's main thread reads the stored zip in ranges through the worker's organisation-scoped object store, as `upload.process` already reads uploads.
- The sync pool calls the Compliance API through `ctx.fetch`.

## Module files

`connectors/src/chatgpt/`:

| File | Role |
|---|---|
| `index.ts` | the C4 connector |
| `manifest.ts` | the manifest |
| `credentials.ts` | key and workspace checks |
| `cursor.ts` | cursor with the 29-day clamp |
| `client.ts` | Compliance API over `ctx.fetch` |
| `schemas.ts` | zod schemas for answers |
| `errors.ts` | C4 error mapping |
| `projects.ts` | project listing and per-run lookup cache |
| `listing.ts` | log-event listing |
| `day.ts` | the canonical day builder, shared by both paths |
| `export/zip.ts` | yauzl over the reader, plus U13's own range, name and ratio checks |
| `export/conversations.ts` | stream-json tokens with a size-capped assembler |
| `export/read-export.ts` | the `readExport` generator |

## Credentials (NFR5.34, NFR5.37)
- **What is checked.** `credentials.ts` checks with zod that `apiKey` is 20 to 300 characters and `workspaceId` is 1 to 100, and that both are given or neither.
- **How the key travels.** It arrives per call and is placed only in the `Authorization: Bearer` header by `client.ts`. No module-level state.
- **Errors.** They are fixed text plus the HTTP status and OpenAI's error code, never a caught exception's message.
- **Test.** A planted marker in the key appears in no error, no return value and no request other than that header.

## Outbound calls (NFR5.33)
- **URLs.** `client.ts` builds every URL from a fixed base and fixed path templates, with ids passed through `encodeURIComponent`. The method is always `GET`, and paging tokens go only in query values.
- **ESLint block.** For `connectors/src/chatgpt/**`, a copy of U12's, it bans:
  - the globals `fetch`, `XMLHttpRequest` and `WebSocket`;
  - importing `node:http(s)`, `net`, `tls`, `dgram`, `undici` and `openai`.
- **Export-only connections.** The worker passes the connection's stored external account. When it is null, `listChanges` and `describeScopes` return at once without a request.

## Projects, fail closed (NFR6.12, BR3.4)
- **API path.** `projects.ts` resolves each conversation's project once per run.
  - It takes the project from the event when the event carries one, otherwise from one lookup call. Results are cached in a Map for that run.
  - A failed lookup, or no project, gives `unknown`. The conversation is then dropped before any change is made, and counted as "project unknown".
- **Export path.** A conversation's project is read from its project field (today `gizmo_id` starting `g-p-`). A missing or malformed field means "outside projects": the conversation is counted and never yielded.

## Reading the stored zip
The thread never touches the store. Its reader `{ size, read(offset, length) }` sends a read request to the job's main thread. The main thread answers with `store.forOrganisation(row.organisationId).getRange(row.objectKey, offset, length)` and transfers the bytes back without copying them.

- **What the main thread checks.**
  - The object key and organisation come only from the stored import row, never from the thread.
  - `offset` and `length` must be integers with `offset ≥ 0`, `1 ≤ length ≤ 8 MB` and `offset + length ≤ size`.
  - Any other request is a programming error. The thread is stopped and the import is marked `failed` with 'the export could not be read'.
- **Read-ahead window.** The reader keeps one 1 MB window. A read inside the window is served from memory. Any other read fetches `max(length, 1 MB)` from `offset`, clamped to the end of the object.
- **Bound on fetches.** One pass makes at most about 1,250 fetches for a 200 MB export:
  - up to 16 for a 16 MB central directory;
  - up to 1,000 local headers;
  - one per 1 MB of picked entry data.

## Untrusted zips (NFR5.35)
`export/zip.ts` runs these checks in order. A failure in checks 1 to 3 or check 5 raises `ExportRefused(reason)`, and the import becomes `refused`.

1. **Directory.** The end-of-central-directory record, and its Zip64 form when present, gives at most 100,000 entries and a central directory of at most 16 MB lying inside the file. yauzl is opened with `lazyEntries: true`, `validateEntrySizes: true`, `strictFileNames: true` and `autoClose: false`.
2. **Names and methods.** While walking the directory, which reads names only and inflates nothing, the checker picks the top-level entries matching `^conversations(-\d{3,})?\.json$` exactly, at most 1,000 of them. It refuses:
   - a duplicate name;
   - an entry where `isEncrypted()` is true;
   - a compression method other than 0 (stored) or 8 (deflate).

   Every other entry is ignored, nested zips included.
3. **Ranges, for picked entries only.** For each picked entry, U13 reads its 30-byte local header plus the name and extra lengths it states. This is one read each, at most 1,000. The entry's range is then `[localHeaderOffset, localHeaderOffset + 30 + nameLength + extraLength + compressedSize)`. A range outside `[0, size)` is refused, and so is any overlap between two picked ranges (sorted, neighbours compared). Entries that are never inflated cannot amplify, so they are not checked.
4. **Per conversation.** `export/conversations.ts` runs stream-json's `parser` with `packKeys`, `packStrings` and `packNumbers` false and `streamValues` true, so a long value arrives in chunks and is never buffered whole by the parser. U13's assembler joins the chunks into values and feeds stream-json's `Assembler` one value at a time, keeping a count of characters for the current top-level element.
   - Past 20 MB, it drops the partial object, discards tokens until the element's depth closes, and yields a `too-large` problem.
   - Test: a conversation holding one 200 MB string is skipped, within the memory budget.
5. **Inflate.** Each picked entry's read stream passes through a counting Transform, which runs while bytes flow, not at the end. It raises `ExportRefused` if inflated bytes exceed 2 GB across all entries, or if one entry's inflated bytes exceed `100 × max(compressedSize, 1 MB)`. The 1 MB floor lets small entries hold ordinary text. Inflated bytes are parsed and dropped as they pass, so this guards time, not memory.

Nothing touches the file system: all reading is through the reader and in-memory streams.

## Memory (NFR4.15)
- **Pools.** `worker/src/ingestion/index.ts` gains a fourth runner pool, `{ handlers: { 'export.scan', 'export.import' }, slots: 1 }`, beside the upload pool, which keeps `INGESTION_UPLOAD_CONCURRENCY`, default 1. `worker/src/main.ts` already starts one runner per slot of each pool and needs no change.
- **Fixed size.** The pool's size is fixed at 1, with no setting: a second slot would need its own 256 MB.
- **What this means for people.** Imports never wait for document uploads and uploads never wait for imports. Two imports queue one behind the other.
- **Worker budget (1 GB).**

| Use | Limit |
|---|---|
| Document extraction (U8), one at a time | 512 MB |
| Export job, one at a time | 256 MB |
| Node baseline, four sync runners and their pages | 256 MB |

Infrastructure Design measures the baseline at peak sync to confirm it stays within its 256 MB share.

- **Export job budget (256 MB over the baseline).**

| Item | Bound | How |
|---|---|---|
| Thread V8 heap | 192 MB | `resourceLimits: { maxOldGenerationSizeMb: 176, maxYoungGenerationSizeMb: 16 }`. Holds one assembled conversation (20 MB of JSON, about 120 MB as objects) and the page being built |
| Thread start-up (isolate, code) | 10 MB | measured in the memory test |
| Read window | 2 MB | 1 MB in the thread, 1 MB arriving, transferred rather than copied |
| Inflate and parse buffers | 2 MB | zlib's 32 KB window, 64 KB chunks, the parser's chunk buffer |
| Page on the main thread | 20 MB | at most 100 documents and 10 MB of text (at most 20 MB as two-byte strings), copied once when posted |
| Page request body | 30 MB | the page closes once its documents' serialised JSON (`Buffer.byteLength(JSON.stringify(text))`, escapes included) reaches 30 MB; a document that alone exceeds it is refused as `too-large`. `day.ts` also drops control characters other than tab and newline from the text (BR4.3 normalising) |
| **Total** | **256 MB** | |

- **Pages: one at a time.** The thread posts a page, then waits for the main thread's `ack`, which comes after `pageCommit` succeeds, before it builds the next. One page is in flight at any time.
- **Out of memory.** Node ends only the thread, with `ERR_WORKER_OUT_OF_MEMORY`.
  - The handler marks the import `failed` with 'the export needs more memory than an import may use'.
  - `export.import` has `retryLimit: 0`, because a retry would fail again in the same place. The person can re-upload.
  - The worker process and its other jobs carry on.
  - A conversation just under the 20 MB cap fits the heap with room to spare, tested with a 19 MB conversation.
- **Measurement.** Peak RSS of a whole test worker process, with the thread running, minus its RSS before the job, sampled every 100 ms.

## Run lifecycle (NFR10.12, BR6.4)
- **Status changes.** One function in `api/src/ingestion/export-repo.ts` makes every status change, as `UPDATE ... WHERE id = $1 AND status = ANY($from)`.
  - Allowed changes:
    - `scanning` to `choosing`, `refused` or `failed`;
    - `choosing` to `importing` or `failed` (the 7-day choosing window ends);
    - `importing` to `done` or `failed`.
  - `done`, `refused` and `failed` never change again.
  - When no row is updated, the caller has lost and stops without writing anything more. The import counter is incremented only when a row is updated.
- **The scan.** `export.scan` writes only the import row, and only through `scanning` to its next status. A retried or duplicate scan finds the row moved on and stops, so the scan needs no run claim. An import is queued only on the move from `choosing` to `importing`, so a scan and an import never read the same object at once.
- **Claim and renewal.** `export.import` opens its run with `start(trigger: 'export')`.
  - `start` skips the breaker check and returns the skip reason; a skip becomes `failed`.
  - Every 2 minutes, the main thread calls `POST /internal/ingestion/sync-runs/{id}/renew`. Renewal sets `sync_running_until` to now plus `RUN_CLAIM_MS` (10 minutes) when the claim is still this run's. Otherwise the route answers 409, and the job stops the thread and marks the import `failed`.
- **Hang watchdog.** The main thread renews only if the thread has posted a read request or a page in the last 10 minutes. Otherwise it stops the thread and marks the import `failed` with 'the import stopped making progress'. The timer and the thread are cleared in `finally`.
- **Finishing.** `finish` for an export run writes counts to the import and leaves `connections.health`, `lastSyncAt` and `lastError` untouched.
- **Job expiry.** pg-boss expires an active job after its expiry time.
  - `export.import`: expiry 2 h 30 min, above the 2-hour stale limit, retry limit 0.
  - `export.scan`: expiry 30 min, retry limit 2.
  - Both types are added to `JOB_TYPES` in `db/src/queues.ts`. `setupJobQueue` gains per-type options that override `QUEUE_DEFAULTS` for these two. `ensureQueue` creates them with those options, run by the `migrate` step. The types are new, so no existing queue needs updating. Code Generation confirms the pg-boss option names.
- **Stale imports.** `source.orphan-cleanup` marks imports in `scanning` or `importing` for more than 2 hours as `failed`, through the same status-change function, so a late write from the job is refused. It also deletes `exports/` objects and abandoned multipart uploads that have no open import.

## Uploads and caps (NFR5.36)
- **The upload route** (C1). Role and 404 rules as NFR5.36.
- **Caps before streaming.** Before any byte is stored, one transaction does all of this:
  - locks the connection row with `SELECT ... FOR UPDATE`;
  - takes `pg_advisory_xact_lock(hashtext('export-import:' || personId))`;
  - counts open imports (`scanning`, `choosing`, `importing`): at most 3 for the connection and 1 for the person;
  - inserts the row as `scanning`.

  Two uploads at once queue on the locks, so the second sees the first's row.
- **Streaming.** The body is then streamed with `putStream` to `exports/<organisationId>/<importId>.zip` through a byte counter.
  - Past 200 MB, the multipart upload is aborted, the route answers 413, and the row goes to `failed`.
  - A broken stream also leaves the row `failed`, with no object.
  - `export.scan` is queued only after the stream completes.
- **Test.** Two concurrent uploads by one person: one is accepted and one gets 409.

## Content and logs (NFR6.11)
- **What errors, reports and logs hold.** Error messages are fixed strings with codes and ids. Import reports hold counts, problem codes, conversation ids and titles. Titles are shown only to the uploader and Admins, through the 404 rule.
- **The counter.** `ingestion_export_imports_total{result}` is incremented in the status-change function when an import reaches `done`, `refused` or `failed`.

## Isolation (NFR14.7)
- **The table.** `export_imports` has `organisation_id` and a row-level security policy like U8's tables, with `ce_api` grants. It is added to `ISOLATED_TABLES` in `scripts/check-isolation.ts`.
- **Tests.** The four export routes, the renew route and both job types each get an organisation B against A isolation test.
- **Reading the stored zip.** The worker's ranged reads go through `forOrganisation`, which refuses a key outside that organisation.

## Limits
| Item | Limit |
|---|---|
| Upload size | 200 MB |
| Open imports | 3 per connection, 1 per person |
| Zip entries | 100,000 |
| Central directory | 16 MB |
| Shard files | 1,000 |
| Inflated total | 2 GB |
| Inflation ratio | 100 × max(stored size, 1 MB) |
| One conversation | 20 MB |
| Export job memory | 384 MB (raised from 256 MB after measurement: 292 MB on macOS, 322 MB on CI, 2026-12-10); thread heap 176 + 16 MB |
| Page | 100 documents, 10 MB text |
| Read | 1 MB window, 8 MB at most |
| Claim | renewed every 2 min to 10 min ahead |
| Watchdog | 10 min with no progress |
| Job expiry | 2 h 30 min import, 30 min scan |
| Stale import | 2 h |
| Choosing window | 7 days |
| Projects | 100 per connection; `describeScopes` 2,000 in 25 s |
| `listChanges` | 45 s |
| API window | 29 days |
