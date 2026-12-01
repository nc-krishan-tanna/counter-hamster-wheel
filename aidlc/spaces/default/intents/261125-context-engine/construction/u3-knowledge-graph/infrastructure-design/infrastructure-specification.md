# Infrastructure Specification — U3 knowledge graph

U3 adds no container, host, database, secret or setting. It is a module in `api` on the two shapes U1 designed (`../../u1-walking-skeleton/infrastructure-design/infrastructure-specification.md`). Logical components are in `../nfr-design/logical-components.md`; answers in `infrastructure-design-questions.md`.

## Deployment

| Facet | Choice | Rationale |
|---|---|---|
| Compute model | No change: U3 runs in `api` (routes, C7 interfaces, the `user.deactivated` handler) | `logical-components.md` |
| Networking | No change; U3 makes no outbound calls | `../nfr-design/reliability-design.md` NFR10.5 |
| Storage | U3's tables, indexes and the search table in the existing database, created by `migrate`; a few hundred megabytes per organisation at 10,000 items | Fits U1's Supabase Pro plan and the self-hosted volume |
| Environments | No change; plus an ephemeral load-test stack inside CI jobs when needed (Q1) | Team practice; Q1 |
| IaC approach | No change; migrations are code; the load-test path list in `test/load/u3-paths.txt` | Q1 |
| Resource sizing | No change from U1; the load test confirms the targets on the CI runner's stack | `../nfr-design/performance-design.md` |

## Infrastructure Services

| Service | Role | Configuration | Notes |
|---|---|---|---|
| PostgreSQL (both shapes) | database, search | U3 migrations add the item, version, link, type, ownership-change, confirmation and search tables, their GIN and partial link indexes, row-level security, insert-only grants and triggers (`../nfr-design/security-design.md`) | Additive only, so the previous image still runs for rollback |
| GitHub Actions | CI | A load-test job that runs only when a pull request changes a path in `test/load/u3-paths.txt` (Q1) | See `cicd-pipeline.md` |

## Shared Infrastructure

| Shared Resource | Owner Unit | Consumer Units | Access Boundary |
|---|---|---|---|
| `KnowledgeGraphWriter` | U3 | U6 only | C7 module-boundary lint rule |
| `KnowledgeGraphReader` | U3 | U5, U6, U7, U14, U17 | C7 interface |
| Load-test harness and path list (`test/load/`) | U3 | Later units add their own tests and paths | Reviewed like code |
| Database, CI, deploy | U1 | Every unit | As in U1 |

## Sources
- `../nfr-design/` (security, performance, reliability, logical components).
- `inception/domain-design/components.md`, `../functional-design/functional-spec.md`, `inception/contract-design/contract-summary.md` (C7).
- `infrastructure-design-questions.md` Q1 and summary.
