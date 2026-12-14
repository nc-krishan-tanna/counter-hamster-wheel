# Infrastructure Specification — U6 proposal workflow

U6 adds no deployable. It is code inside `api`, plus one job runner in the same process, on the database and queue the earlier Units already run.

## Deployment

| Facet | Choice | Rationale |
|---|---|---|
| Compute model | The existing `api` container; a second `api` copy may run beside it | NFR4.1: no local state, locks are database locks |
| Job runner | `proposal.reassess` on its own runner created in `main.ts`, in `api` | A slow AI call must not delay `user.deactivated` (reliability design); no `ce_worker` grant needed |
| Networking | No new port, route prefix or outbound connection; the AI call goes through U4's gateway as before | NFR12.1 |
| Storage | Eight new tables and new columns in the existing PostgreSQL database, with row-level security | Same pattern as U1 to U5 and U17 |
| Environments | dev, CI and the live copy as today; the migration runs at start-up through the existing `migrate` step | No new environment |
| IaC | The Compose file and workflows are unchanged | No new service or setting |
| Sizing | Within the reference host of NFR4: 2,000 open and 100,000 stored proposals | `../nfr-requirements/scalability-requirements.md` |

## Infrastructure Services

| Service | Role | Configuration | Notes |
|---|---|---|---|
| PostgreSQL | database | New tables, indexes and grants of `../nfr-design/security-design.md` and `performance-design.md`; `insert_only` triggers on history tables | The migration backfills parties for open proposals |
| pg-boss queue (in PostgreSQL) | queue | `proposal.reassess` added to `JOB_TYPES`; 5-minute expiry, default retries, deferred retries by `DeferError` | Enqueued inside the proposal transaction |
| `rate_limit_counters` | rate limits | Three new `LIMITS` entries: `proposal_raise`, `draft_write`, `proposal_act` | Shared by all `api` copies |

## Shared Infrastructure

| Shared Resource | Owner Unit | Consumer Units | Access Boundary |
|---|---|---|---|
| `proposals`, `decisions` tables | U1 and U3 (created), U6 (widened) | U17, U9, U12 raise proposals through `propose` | Only through the proposal path; U6 widens checks additively |
| Knowledge graph writer and reader | U3 | U6 | In process; U3 gains `approvalPartiesFor`, the empty-owners create, confirmed-replaces apply, and an injected reroute call |
| Job queue and runner | U8 | U6 | Existing `createRunner`; U6 adds one job type |

## Sources
- `../nfr-design/*.md`, `../nfr-requirements/tech-stack-decisions.md`, `../functional-design/functional-spec.md`.
