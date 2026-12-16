# Infrastructure Specification — u9-extraction

Upstream: `../nfr-design/` (all six files), `../functional-design/functional-spec.md`, `inception/domain-design/components.md`, `inception/contract-design/contract-summary.md`. U9 adds **no new container, service, network path or cloud resource**. It runs inside the existing `api` and `worker` containers and the existing PostgreSQL database, on both the self-hosted Compose install and the hosted service, which share the same images.

## Deployment

| Facet | Choice | Rationale |
|---|---|---|
| Compute model | Existing containers: handler in `worker`, routes and jobs in `api` | NFR12 (containers only); NFR4 (one host); no new service to run |
| Networking | `worker` to `api` over the existing private internal address (C1); `worker` to the object store (read only, existing); model calls through `api`'s gateway route (existing) | No new ingress or egress; the hosted provider path is U4's and unchanged |
| Storage | New tables in the main PostgreSQL database, one migration (`db/src/migrations/0026_extraction.ts`): `extraction_documents`, `extraction_runs`, `read_passages`, `extraction_statements`, `sightings`, `item_strength`, `extraction_usage`; RLS on each; grants to `ce_api` only (the worker never touches them directly). On `proposals`, two columns with defaults: `unsure` (false) and `re_raised_from` (null); source excerpts sit in the existing `sources` JSON | NFR14.1, C1 worker-through-API rule |
| Queues | Two pg-boss queues in the same database: `content.changed` (exists, gains its consumer) and new `content.backfill`. Both in `JOB_TYPES` and `QUEUE_OPTIONS` in `db/src/queues.ts`; `content.backfill` is created with `expireInSeconds: 900` and the default retries. `content.changed` already exists and `ensureQueue` does not change an existing queue, so its setting stays pg-boss's default, which is also 900 s; the `QUEUE_OPTIONS` entry records it for new installs. Queues are created only by `migrate` (api and worker run with `migrate: false`), so the queue list change ships in the same release as the migration. New recurring job `extraction.backlog-check` in `JOB_TYPES`, scheduled hourly by `api` | NFR design review 2 Minor 1; 900 s gives 4 min of work, a 30 s model call, its split retry and margin (review 2 Minor 2) |
| Environments | Same as every unit: local Compose, CI, the team's live hosted copy (deploy on merge), self-hosted installs on release tags | team.md Deployment |
| IaC | Unchanged: `compose.yaml`, `compose.hosted.yaml`, `deploy/cloud-init.yaml`; no new variables | Nothing new to provision |
| Configuration | No new environment variable. The daily cap is an Admin setting in the database (default 2,000) | NFR4.3 |
| Resource sizing | Worker gains 3 runners (2 everyday, 1 backfill), each one job at a time. Worst case each holds one version's text at U8's 25 MB limit, about 50 MB as a JavaScript string, plus a 50-passage batch: about 160 MB for the three together. The worker's limit was already raised to 1280m after the U13 load test showed it tight, so `compose.yaml` raises `worker` `mem_limit` to 1536m, and `worker/src/extraction/` is added to `test/load/u13-paths.txt` so the load test runs on changes to U9's handler. Database growth about 750,000 rows per organisation per year (NFR4.6) | NFR4 |

## Infrastructure Services

| Service | Role | Configuration | Notes |
|---|---|---|---|
| PostgreSQL (existing) | database and job queue | 7 new tables with RLS and the indexes in scalability-design SD7; two queues, one recurring job | the U8 sweep queries gain a `NOT EXISTS` on `extraction_runs` (index on organisation, source document, content hash, status) |
| Object store (existing, Garage or MinIO) | text of source versions | read only from U9 | U9 never writes; `release` goes through U8's route |
| AI gateway (existing, in `api`) | model calls | new `extraction` pool, 2 slots per organisation per server copy | U4 change |
| Alert sampler (existing, in `api`) | alerts | two histograms and four counters added | observability-design |

## Shared Infrastructure

| Shared Resource | Owner Unit | Consumer Units | Access Boundary |
|---|---|---|---|
| `content.changed`, `content.backfill` queues | U8 (publisher) | U9 (consumer) | job payload ids, hash, `changedAt`, `trigger`; no content |
| Source document versions and text | U8 | U9 | U8's internal routes W12 only |
| AI gateway pools | U4 | U5, U9, U14, U17, U19 | `pool: 'extraction'` for U9 only |
| Proposals and apply transaction | U6 | U9 (hook, extraction fields) | U6's `POST /proposals` and the in-process apply hook |
| Item reads and search | U3 | U9 (strength, sightings) | in-process additions to U3's read and search |
