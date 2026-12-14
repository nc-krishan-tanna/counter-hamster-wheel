# Tech Stack Decisions — U6 proposal workflow

U6 adds no container, service or dependency. It is TypeScript inside `api`, on the stack U1 to U5 and U17 use (Node.js, Fastify, Kysely, PostgreSQL, zod, Vitest). Rule IDs are `BRx.y` in `../functional-design/rules.md`. No questions were asked in this stage; the numbers in the requirement files are assumptions the person may change at the approval gate.

| Area | Choice | Why | Alternatives rejected |
|---|---|---|---|
| Language | TypeScript strict in `api`; no Rust crate | Work is waiting on the database; one language keeps the build simple | Rust native module (build cost for no speed gain) |
| Storage | New tables `approval_parties`, `approvals`, `change_requests`, `supports`, `reassessment_links`, `drafts`, `gap_requests`, `support_settings`, and wider checks on `proposals` and `decisions`, in the existing database with row-level security | Same pattern as U1 to U5; history stays append-only (NFR9.1) | A separate workflow engine or event store (a new service to run for no gain) |
| Concurrency | PostgreSQL row locks, item ids ascending then the proposal, in one transaction | Already how U1's decision works (reliability design); correct across `api` copies | In-process locks (wrong with two copies); optimistic retries only |
| Assessment | U5's `ImpactAssessment.assess` called by the `proposal.reassess` job and stored per revision | Contract C7; keeps the 40-second AI wait out of the request (NFR1.1) | Waiting for the assessment inside the request |
| Jobs | `proposal.reassess` in the existing job runner (C3, pg-boss); the job runs through `api`'s internal route with the organisation set, so `ce_worker` gets no direct table grant | Same pattern as U5, U8 and U12 | A separate scheduler |
| Reads and writes of items | U3's `KnowledgeGraphReader` and `KnowledgeGraphWriter` in process, with the additive changes named in `functional-spec.md` | Contract C7; no direct table access to another unit's data | Querying U3's tables directly |
| Rate limit | U2's `rate_limit_counters` | Already shared by all `api` copies | A per-process counter |
| Metrics | `ce_` metrics on the existing endpoint (see `observability-requirements.md`) | NFR13 | A second metrics path |
| Tests | Vitest with U4's stub provider, tests first, 80% line coverage, a concurrency suite and a migration-on-seeded-data test | NFR11, NFR10 | Real-provider tests in CI |

## Requirements carried by these choices

| ID | Requirement | Pass/fail check |
|---|---|---|
| NFR11.1 | Tests are written first for every U6 layer, the unit's line coverage is at least 80%, and CI runs them on every change | Red outputs recorded in Code Generation; CI green; Build and Test coverage check |
| NFR12.1 | U6 adds no container and no cloud-specific dependency | No new service in the Compose file and no new package in `package.json` |

## Sources
- `inception/requirements-analysis/requirements.md` (NFR4, NFR10, NFR11, NFR12, NFR13).
- `construction/u3-knowledge-graph/nfr-requirements/performance-requirements.md` (apply 500 ms p95).
