# Reliability Design — U8 ingestion framework

Designs for `../nfr-requirements/reliability-requirements.md`. Answers are in `nfr-design-questions.md` (summary confirmed); rules in `../functional-design/rules.md`; workflows in `../functional-design/functional-spec.md`.

| Requirement | Design |
|---|---|
| NFR10.1 (failures stay with their connection) | One job per connection with its own timeouts (`performance-design.md`). The sync handler catches every error, reports it through the finish route, and completes the job: a failed sync is not retried by the queue, because the next check is the retry (BR4.2). Readiness is unchanged and checks neither connections nor the object store |
| NFR10.2 (no loss, no duplicates on crash) | Order per page: write objects, then commit rows, jobs and cursor in one transaction. A crash before the commit leaves only orphan objects, which `source.orphan-cleanup` removes after a day. A crash after the commit is invisible, because the next run resumes from the saved cursor and BR3.6's hash check writes nothing for documents already stored. The `content.changed` idempotency key `sourceDocumentId:contentHash` stops a second job for the same version |
| NFR10.3 (no lost uploads) | `api` answers 202 only after the object is written and the source document row and `upload.process` job are committed together. `upload.process` retries per C3 (3 attempts, backoff); after that it is dead-lettered and the upload is marked `damaged` with the uploader notified |
| NFR10.4 (failure rule) | The finish route applies BR4.1 in one transaction: it updates `consecutive_failures`, `health`, `failed_since` and `last_error`, and calls Notify on a change to or from `failed`. Rate-limited syncs count; an all-skipped sync counts; a breaker skip does not (below) |
| NFR10.5 (push never fails a connection) | Push-setup failures set `push_active = false` and leave health untouched. The scheduler re-queues push-setup for connections whose push is missing or expires within 24 hours |
| NFR10.6 (removal jobs complete) | Each removal job works in batches of 200: delete the objects (`DeleteObjects`; a missing key counts as deleted), then null the references in one statement. It re-reads what is left on each run, so a retry continues where it stopped. Retries and dead letters follow C3 |
| NFR10.7 (backups) | Hosted: Supabase Storage in the same EU project, covered by its backups. Self-hosted: the object store's data volume is included in the backup steps `deploy/README.md` gives for the database (infrastructure design writes them). After a restore, `source.orphan-cleanup` also finds rows whose object is missing: a synced document's version is marked for re-fetch, by resetting the connection cursor for a full listing, and an upload is marked `damaged` with its uploader notified |
| NFR10.8 (object store down) | Every object-store call has a 30-second timeout and 2 retries with jitter in the S3 client. A sync that still cannot write reports `storage-unavailable` as a passing failure. `POST /uploads` answers 503 `dependency-unavailable` and stores nothing |
| NFR12.1 (S3 API only) | Only the `ObjectStore` interface (put, get, delete, delete-many, presign, list by prefix) touches the store, implemented once on `@aws-sdk/client-s3` and tested against a MinIO testcontainer |

## Per-kind circuit breaker (Q3)

- **Counting.** The finish route counts passing failures per kind with the shared `rate_limit_counters` table: rule `connectorKindFailures`, a 300-second window, keyed on the kind. Access failures are not counted; they are about one organisation's credentials. The table's windows are fixed and clock-aligned, so the breaker reads the current and the previous window's counts and adds them. Failures straddling a window boundary still trip it, and nothing older than 10 minutes counts.
- **Opening.** When that sum reaches 20, `api` writes `connector_kind_breakers (kind_id, open_until = now + 5 minutes)`, an upsert that only moves `open_until` forward. The table is install-wide, holds no organisation data and has no row-level security. `api`'s application role is granted `select, insert, update` on it in the migration, the same way it already writes `rate_limit_counters` outside an organisation.
- **While open.** The scheduler skips that kind, and the sync-start route answers `skip` with reason `provider-unavailable`. A sync already running finishes normally. Skipped syncs do not touch `consecutive_failures`. `GET /connections` shows `providerUnavailable: true` for that kind's connections, so Settings can say the provider is down.
- **Closing.** After `open_until`, the next scheduled sync of each connection runs as normal (half-open). If failures reach 20 again within the window, the breaker re-opens for another 5 minutes.
- **Sync now.** "Sync now" ignores the breaker, so an Admin can still try.
- **Metrics.** Opening and closing are counted, and `ingestion_breaker_open{kind}` is a gauge.

## Failure modes

| What fails | What happens | Recovery |
|---|---|---|
| One provider account (expired token) | That connection fails at once; Admins notified | Admin updates credentials; a sync runs at once |
| A whole provider | Breaker opens after 20 failures; syncs pause 5 minutes | Automatic, half-open after 5 minutes |
| Object store | Syncs fail `storage-unavailable`, uploads 503 | Automatic when the store is back |
| Worker copy dies mid-sync | The run guard's `sync_running_until` passes after 10 minutes, then pg-boss expires the job (default 15 minutes) and retries it, resuming from the cursor | Automatic |
| `api` copy dies mid-commit | Transaction rolls back; worker's commit call fails; sync fails passing | Next check |
| Connector code throws or hangs | Caught or timed out; that connection fails passing | Next check; breaker if widespread |
| Extraction tool crashes or hangs | Killed; upload `damaged` | Uploader notified |

## Sources

- `../nfr-requirements/reliability-requirements.md` NFR10.1 to NFR10.8, NFR12.1.
- `nfr-design-questions.md` Q3.
- `../functional-design/rules.md` BR3.5, BR3.6, BR4.1, BR4.2; `../functional-design/functional-spec.md` W4, W8, W10.
- `inception/contract-design/contract-summary.md` C3 retry and dead-letter policy, C8 readiness.
