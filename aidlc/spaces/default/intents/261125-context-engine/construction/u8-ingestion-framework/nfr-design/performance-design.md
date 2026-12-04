# Performance Design — U8 ingestion framework

Designs for `../nfr-requirements/performance-requirements.md`. No latency targets are set in U8 (NFR requirements Q3, Q5); these designs keep every path bounded and measurable. Answers are in `nfr-design-questions.md` (summary confirmed); workflows are in `../functional-design/functional-spec.md`.

| Requirement | Design |
|---|---|
| NFR1.1 (no avoidable delay) | A verified push calls `requestSync` (`scalability-design.md`), which queues `connection.sync` at once unless one is already pending, so a burst of pushes merges into one job. The worker's sync runners poll every second (the runner's default). Without push, the `api` timer runs every 60 seconds and calls `requestSync` for connections whose `nextCheckAt` passed. Push-to-job and save-to-job timings are exported (`observability-design.md`) |
| NFR4.1 (call time limits) | Each connector call gets an `AbortSignal.timeout(ms)` in its context (30 s for testConnection and describeScopes, 60 s for listChanges and fetchDocument), and the `fetch` passed to the connector carries the same signal. A connector that ignores the signal is abandoned when it fires: the sync records `timeout` and moves on |
| NFR4.2 (bounded sync) | The handler counts documents and checks a monotonic clock (`performance.now()`) between pages. At 500 documents or 8 minutes it commits the page in hand and calls `finish` with `continue: true`, which ends this run and calls `requestSync` with trigger `continuation`. Runs stay well inside pg-boss's default 15-minute job expiry, so only a truly stuck job is expired and retried |
| NFR4.3 (syncs at once) | The existing runner (`api/src/jobs/runner.ts`) handles one batch at a time, one job after another. The worker therefore starts separate runner instances per job type, each with `batchSize: 1`: `INGESTION_SYNC_CONCURRENCY` runners for `connection.sync` (default 4), `INGESTION_UPLOAD_CONCURRENCY` for `upload.process` (default 2), and `INGESTION_LISTENER_SLOTS` for `connection.listen` (default 4). The existing runner, with its email and other types, stays as it is. A slow sync, upload or listener therefore never holds up another type. No change to the queue interface is needed |
| NFR4.4 (fast push answer) | The push route does a token-hash index lookup, at most two rate-limit upserts, an in-memory signature check and one `requestSync` (a single-row update plus at most one enqueue). It makes no provider or object-store call; everything else happens in the job |
| NFR4.5 (bounded uploads) | Streaming end to end: multipart stream, counting transform, `@aws-sdk/lib-storage` `Upload` to the object store in 5 MB parts. The worker downloads to the scratch folder by stream before spawning `ce-extract` |
| NFR4.6 (paged lists) | `GET /connections` is one query with no paging (tens of rows), with health computed in SQL. Scope options pass the connector's own paging through C1 cursors (default 50, at most 200) |
| NFR5.8 (extraction limits) | The 60-second kill and 512 MB rlimit (`security-design.md`) also bound the CPU and memory any one upload can take |

## Hot paths and their database work

- **Page check.** One query per page: `select external_id, current_content_hash from source_documents where connection_id = $1 and external_id = any($2)`, served by the unique index `(connection_id, external_id)`.
- **Page commit.** One transaction per page. Inserts are batched (one multi-row insert per table), followed by one enqueue per changed document. A page holds at most 100 documents, the page size the worker requests from `listChanges`.
- **Scheduler.** For each active organisation, one indexed query on `(state, next_check_at)` with a partial index `where state = 'active'`.

## Sources

- `../nfr-requirements/performance-requirements.md` NFR1.1, NFR4.1 to NFR4.6; `../nfr-requirements/security-requirements.md` NFR5.8.
- `../functional-design/functional-spec.md` W4, W5, W7, W8.
- `nfr-design-questions.md` (carried-in points).
