# Scalability Design — U8 ingestion framework

Designs for `../nfr-requirements/scalability-requirements.md`. Sizes are measured and tuned in U20 (NFR requirements Q3). Answers are in `nfr-design-questions.md` (summary confirmed).

| Requirement | Design |
|---|---|
| NFR4.7 (no local state) | All U8 state is in PostgreSQL (rows, cursors, health, run and pending flags, breaker state) or the object store (text, raw files). The worker's scratch folders are temporary and deleted per file. Two worker copies take jobs through pg-boss's leases; the run guard below means one sync per connection at a time |
| NFR4.8 (several `api` copies) | The scheduler timer runs in every `api` copy and calls `requestSync`, whose single-row update lets only one copy queue the job. Push-setup uses the same pattern with its own flag. The daily `source.*` jobs use the idempotency key `<job>:<UTC date>` (organisation-scoped by the queue), meant to run once a day, so the key's 12-hour memory is what is wanted |
| NFR4.9 (large connections in steps) | Continuation runs (`performance-design.md`) with the cursor saved per page. pg-boss serves jobs in creation order within a queue, so a long first sync interleaves with other connections' syncs instead of blocking them. The sync runner count is per worker copy, so a second copy adds capacity |
| NFR4.10 (storage outside the database) | Text and raw files in the object store under organisation prefixes; the database keeps references, hashes and the paragraph index. `sync_runs` older than 30 days are deleted by the daily `source.retention` job. Growth gauges are exported for U20 |
| NFR4.11 (one listener per connection) | A `connection.listen` job runs the connector's `listen` for a bounded stretch (9 minutes), then ends it and asks `api` to queue the next stretch. It runs on its own runner instances (`INGESTION_LISTENER_SLOTS`), so it never blocks syncs. `api` grants a stretch only through the listener guard: `push_subscriptions.listener_until` is set to now + 10 minutes by a conditional update that succeeds only when no other stretch holds it. A second job for the same connection is refused and completes. If a copy dies, `listener_until` passes and the next push-setup check queues a new stretch, so there is never more than one listener per connection |

## Run guard: one sync per connection without queue changes

The queue's idempotency key (C3) remembers a key for 12 hours after the job finishes, so it cannot stand in for "at most one sync per connection at a time". `api` keeps the guard on the connection row instead (BR3.4):

- `requestSync(connectionId, trigger)`: `update connections set sync_pending = true, sync_trigger = $trigger where connection_id = $1 and sync_pending = false returning 1`. Only when a row comes back does it enqueue `connection.sync`, with no idempotency key. Pushes, the timer and Sync now that arrive while a job is pending change nothing, so they merge.
- Sync start (internal route): `update connections set sync_pending = false, sync_running_until = now() + interval '10 minutes' where connection_id = $1 and (sync_running_until is null or sync_running_until < now())`.
  - If the update succeeds, the run starts.
  - If another run is still active, the route answers `busy`. The worker calls the queue's `defer` for 30 seconds, so the job runs once the active run has finished and no attempt is used.
  - Because `sync_pending` is cleared when a run starts, a push during a run sets it again, and one follow-up job runs afterwards. Nothing is lost.
- Finish (internal route): clears `sync_running_until`. With `continue: true` it then calls `requestSync` with trigger `continuation`.
- A worker that dies mid-run leaves `sync_running_until` to pass after 10 minutes. The expired job's retry then starts a fresh run from the saved cursor.
- Push-setup uses the same pattern with `push_setup_pending`. The timer only asks again when `push_setup_requested_at` is over an hour old.

## Scaling knobs (tuned in U20)

| Setting | Default | Effect |
|---|---|---|
| `INGESTION_SYNC_CONCURRENCY` | 4 | Syncs at once per worker copy |
| `INGESTION_UPLOAD_CONCURRENCY` | 2 | Extractions at once per worker copy |
| `INGESTION_LISTENER_SLOTS` | 4 | Listen-mode connections one worker copy can hold |
| `INGESTION_PAGE_SIZE` | 100 | Documents per `listChanges` page and per commit |
| Worker copies | 1 | Add a copy for more sync capacity; no code change |

## Sources

- `../nfr-requirements/scalability-requirements.md` NFR4.7 to NFR4.11.
- `../functional-design/functional-spec.md` W4 to W6; `performance-design.md`.
- `inception/contract-design/contract-summary.md` C3 (leases, idempotency keys).
