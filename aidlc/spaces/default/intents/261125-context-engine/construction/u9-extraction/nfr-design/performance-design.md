# Performance Design — u9-extraction

Upstream: `../nfr-requirements/performance-requirements.md` (NFR1.1 to NFR1.8), `../functional-design/functional-spec.md` (WF1, WF2), C3 and C5 in `inception/contract-design/contract-summary.md`.

## Pipeline of one run

```
content.changed (everyday, 2 runners) | content.backfill (first sync, 1 runner, newest first)
  -> worker handler: open run, claim lease            (api, 1 round trip)
  -> read passages list + version text                 (api + object store)
  -> per batch of up to 50 unread passages:
       reserve cap (api)  -> extract call (gateway, pool extraction)
       -> statements, up to 2 at once:
            exact fingerprint lookup (api)  -> if no hit: search-terms + U3 search + comparison
            -> act (sighting | join | raise)
       -> commit batch (api, one transaction)
  -> finish, release text
```

## Decisions

| ID | Design | Meets |
|---|---|---|
| PD1 | **Two queues, two runner pools.** The worker's runner takes jobs in batches and runs them one after another, so priority inside one queue cannot let an everyday job overtake a running backfill job. U8 therefore publishes first-sync content to a separate queue `content.backfill` (same payload) and everyday content to `content.changed`. The worker registers them as U8 registers its pools (`worker/src/main.ts`, `batchSize: 1`): 2 runners for `content.changed`, 1 runner for `content.backfill`. Everyday work never waits behind backfill. Inside `content.backfill`, pg-boss `priority` is the number of whole days from 2020-01-01 to `changedAt`, so newer documents run first (higher priority first). `QUEUE_OPTIONS` gains both queues with `expireInSeconds: 600` (a job yields at 4 minutes, PD7) and the default retries. A free runner picks up an everyday job within about 1 to 2 seconds (1-second poll) | NFR1.3, NFR1.5 |
| PD2 | Two statements at once per run (`Promise.all` over a window of 2), equal to the extraction pool, so a run never waits on itself; `busy` from the pool only happens across concurrent runs and is retried in-job every 2 seconds for up to 30 seconds | NFR1.4, NFR4.2 |
| PD3 | Calls skipped when they cannot change the outcome: an exact fingerprint match against nearby proposals or sightings skips search-terms and the comparison; no candidates and no nearby proposals skips the comparison (straight to new-item) | NFR1.4 |
| PD4 | `extract` call `timeoutMs` 30,000 (U4's maximum). A batch that times out is split in half and each half retried once at once (down to 5 passages), before the timeout counts as `unavailable/timeout` and defers; keeps a 50-passage batch from failing for size alone | NFR1.4, review 2 Minor 1 |
| PD5 | `search-terms` and comparison calls `timeoutMs` 15,000; small prompts, bounded output (`maxOutputTokens` 200 and 300) | NFR1.4 |
| PD6 | Round trips kept low: one `batches` call per batch carries all statements, outcomes, passages and the lease check; `nearby` and fingerprint lookups are one call per statement | NFR1.2 |
| PD7 | Job yields after 4 minutes: the handler checks elapsed time before each batch; if past 240 s, it releases the lease's renew timer (the lease stays until it lapses or the next claim by the same run) and throws `DeferError(now)`, which re-schedules the same job at once without using an attempt; the run resumes from `batchesDone` | NFR1.6 |
| PD8 | Candidate search uses U3's existing GIN index and `websearch_to_tsquery`; `placesSeen` is joined from ItemStrength (primary key item id) for the BR7.2 boost, one extra indexed join | NFR1.7 |

## Budgets per call

| Step | Budget (95%) |
|---|---|
| Job start | 2 s |
| Open run, claim, passages list, version | 0.5 s |
| `extract`, one batch | 8 s (limit 30 s) |
| Per statement: search-terms 2 s, search 0.5 s, comparison 4 s, act 0.3 s | about 7 s |
| Commit batch | 0.3 s |

A single-statement change: about 18 seconds in U9 (NFR1.2: 90 s).
