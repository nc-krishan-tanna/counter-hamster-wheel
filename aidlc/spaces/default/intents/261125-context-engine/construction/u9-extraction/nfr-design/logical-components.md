# Logical Components — u9-extraction

Upstream: the five design files beside this one; `inception/domain-design/components.md`; C1, C3, C5.

| Component | Lives in | Responsibility | Failure domain and blast radius |
|---|---|---|---|
| Extraction handler | `worker/src/extraction/`, two runner pools (2 for `content.changed`, 1 for `content.backfill`) | consumes both queues; runs WF1 and WF2; holds the lease timer; calls the gateway client and api | one job; a crash loses at most the batch in progress (lease lapses in 2 minutes, pg-boss retries the expired job) |
| Extraction service and internal routes | `api/src/extraction/` | runs, lease, cap reservation, read passages, statements, sightings, nearby lookup; outcome metrics | per organisation (RLS); a failed route call defers or retries the job, never loses content |
| Approval hook | `api/src/extraction/` called from U6's apply | moves sightings to the item, recomputes strength | inside U6's transaction; failure rolls back the approval, which U6 retries |
| Backlog check job | `api/src/extraction/` | hourly: stuck runs, Admin notice, usage purge | hourly; a missed run delays notices only |
| Extraction pool | U4 `api/src/ai-gateway/limits.ts`, `complete.ts` | 2 extraction slots inside the 4 general | per organisation per server copy; extraction can never take Ask's slots or more than 2 general |
| Held-text condition | U8 `api/src/ingestion/content-jobs.ts` queries | skip text with a waiting or reading run | U8's sweeps; worst case text kept longer (bounded by the backlog) |
| Read additions | U3 item read and search, U6 proposal read | `placesSeen`, `sightings` (Admin and owners), excerpt, `unsure`, `reRaisedFrom` | read paths only |
| Display additions | `web/src/screens/` (U19's review screens) | excerpt, unsure mark, "Seen in N places" | display only |
| Settings | U4 AI settings, U19 Settings AI section | daily cap, extraction status | Admin only |

Shared resources: the PostgreSQL database (queue, lease, cap counter, data), U4's gateway and its pools, the object store (read only). No new container, service or network path.

## Changes to earlier units, all additive

- U4: `pool: 'extraction'` and its slot counter; `busy` for a full extraction pool.
- U8: first-sync content goes to the new queue `content.backfill` (same payload); both queues' payloads gain `trigger`; the two sweep queries gain the held-text condition. This replaces the NFR requirements' `backfill` flag and single-queue priority (tech-stack-decisions.md), because the runner cannot let priority overtake a running job (NFR design review 1).
- Job interface (U1): `priority` option on `enqueue`, used for newest-first backfill; `QUEUE_OPTIONS` entries for both queues.
- Alert sampler: two unlabelled histograms and four counters added to its lists.
- U6: apply hook call; `unsure`, `reRaisedFrom`, `sightings`, source `excerpt` on proposals.
- U3: `placesSeen` and `sightings` on item reads; strength boost in search.
- U19: display additions and the cap setting.
