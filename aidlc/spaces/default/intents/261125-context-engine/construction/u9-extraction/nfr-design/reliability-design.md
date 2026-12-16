# Reliability Design — u9-extraction

Upstream: `../nfr-requirements/reliability-requirements.md` (NFR10.1 to NFR10.8), functional design BR1.4, BR1.5, BR2.2 to BR2.5, BR7.4.

## Lease (NFR10.2)

Columns on `extraction_documents`: `locked_by_run_id uuid null`, `locked_until timestamptz null`. All comparisons use the database's `now()`.

| Call | Statement (illustrative) | Result |
|---|---|---|
| `claim` | `UPDATE … SET locked_by_run_id = $run, locked_until = now() + interval '2 minutes' WHERE source_document_id = $doc AND (locked_by_run_id IS NULL OR locked_until < now() OR locked_by_run_id = $run) RETURNING …` | row: run moves to `reading`; a previous holder whose lease expired is put back to `waiting` in the same transaction. No row: `busy`, job defers 30 s |
| `renew` (every 30 s while the job works) | same, but only `WHERE locked_by_run_id = $run AND locked_until > now()` | no row: `409 lease-lost`, job stops |
| `batches`, `sightings`, `finish` | every write first runs the `renew` condition in the same transaction | no row: `409 lease-lost`, nothing written |
| `finish` | clears both columns | — |

The worker's renew timer is cleared in a `finally`, so a job that ends for any reason stops renewing; a crashed worker simply stops, and the lease lapses after at most 2 minutes.

## Retries and defers

| Cause | Behaviour | Attempt used | Counts as deferred (NFR1) |
|---|---|---|---|
| Model `unavailable` (any reason but `busy`) | run to `waiting`, `DeferError` after 1, 2, 5, then 15 minutes | no | yes |
| Extraction pool `busy` | retry in-job every 2 s up to 30 s; then as above, after 1 minute | no | only if it defers |
| Lease held by another run | defer 30 s | no | yes |
| Daily cap reached | defer to 00:00 UTC plus jitter (SD3) | no | yes |
| `invalid-output` | retry the same batch after 1 minute; 3rd failure dead-letters | yes | no (it fails) |
| `lease-lost` | stop without writing; the run is already back to `waiting` for the taker | no | — |
| api unreachable from the worker | as model unavailable (the client already maps it to `unavailable/connection`) | no | yes |

"Deferred" in performance-requirements.md is therefore exactly: the run's state went `reading -> waiting` (or the job deferred before reading) for any reason except `invalid-output`. The run records `everDeferred = true` the first time; the latency metrics read that flag. Review 2 Minor 2 settled.

## Holding text (NFR10.1)

U8's two sweep queries (`source.purge-raw` text part and `source.retention`) gain `AND NOT EXISTS (SELECT 1 FROM extraction_runs r WHERE r.source_document_id = v.source_document_id AND r.content_hash = v.content_hash AND r.status IN ('waiting','reading'))`. `source.remove-content` is not changed; its runs end `gone`. Test: a run waiting past `rawContentRetentionDays` keeps its text.

## Approval hook (NFR10.5)

U6's apply step calls `extraction.onProposalApplied(trx, proposalId, itemId)` inside its transaction; the hook upserts sightings and recomputes `placesSeen`. An exception rolls the approval back, and U6's existing apply retry runs again.

## Hourly backlog check (NFR10.8, BR2.3)

A worker that dies mid-job leaves its pg-boss job `active`; pg-boss expires it after `expireInSeconds` (600, PD1) and retries it with the queue's retries, and the retry takes the lapsed lease over. Only a run whose job has run out of retries, or whose job was discarded, can be left `reading`. The check finds those without asking pg-boss: every `renew` and `claim` writes `heartbeatAt = now()` on the run, so a run is stuck when it is `reading` and `heartbeatAt` is more than 15 minutes old (the job's 10-minute expiry plus margin).

`extraction.backlog-check {}`, scheduled hourly in `api` with the existing recurring-job scheduler (as U8's `source.retention`):
1. Stuck runs: back to `waiting`, `resumeCount` incremented, and a job re-sent to its queue with idempotency key `<sourceDocumentId>:<contentHash>:resume-<resumeCount>`. The C3 key `<sourceDocumentId>:<contentHash>` cannot be reused, because `enqueue` returns the existing job while that key is still in pg-boss's job table. Each one adds 1 to `extraction_stuck_recovered_total`.
2. Organisations whose oldest waiting run is older than 24 hours: one Admin notice per day through U7's notification path, and the Settings banner flag.
3. Usage rows older than 35 days purged.

## Accepted limit

A document reverting to an earlier version is not re-read (NFR10.3).
