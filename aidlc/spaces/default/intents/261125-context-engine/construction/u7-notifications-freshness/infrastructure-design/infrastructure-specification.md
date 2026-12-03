# Infrastructure Specification — U7 notifications and freshness

U7 adds no container, host, database, secret or setting. It is two modules in `api` and one email kind in `worker`, on the two shapes U1 designed (`../../u1-walking-skeleton/infrastructure-design/infrastructure-specification.md`). Logical components are in `../nfr-design/logical-components.md`; answers in `infrastructure-design-questions.md`.

## Deployment

| Facet | Choice | Rationale |
|---|---|---|
| Compute model | No change: the daily check, its 10-minute start timer and Notify run in `api`; email sending stays in `worker` | `../nfr-design/logical-components.md`, NFR design Q4 |
| Networking | No change; U7 makes no new outbound calls (email goes through U2's existing mail provider) | `../nfr-design/security-design.md` |
| Storage | Four new tables in the existing database (notifications, preferences, reminder log, run log), created by `migrate`; growth bounds in `../nfr-requirements/scalability-requirements.md` NFR4.6 | Fits U1's database plan and the self-hosted volume |
| Environments | No change | Team practice |
| IaC approach | No change; the migration and the `JOB_TYPES` entry are code | U1 |
| Resource sizing | No change; the daily check is bounded at 50 seconds per organisation and runs one organisation at a time per copy | `../nfr-design/scalability-design.md` |
| First run after deploy | Reminds about every item already stale; email is capped at 10 per person, the inbox gets every reminder (Q1). The release notes for self-hosters say so | Q1 |

## Infrastructure Services

| Service | Role | Configuration | Notes |
|---|---|---|---|
| PostgreSQL (both shapes) | data, isolation | U7 migration: four tables with row-level security, the indexes in `../nfr-design/performance-design.md`, the same-day unique key on notifications, and `freshness_overdue_organisations()` as a `SECURITY DEFINER` function executable by the system role only | Additive only, so the previous image still runs for rollback |
| pg-boss (existing) | job queue | `freshness.daily-check` added to `JOB_TYPES`, so `migrate` creates its queue and dead-letter queue with the C3 defaults | `email.send` unchanged |
| Mail provider (existing) | email | U2's settings; the worker's `EMAIL_KINDS` gains `notification` | No new secret (NFR5.6) |
| `/alerts` and uptime workflow (existing) | alerting | One new alert line (`monitoring-design.md`) | Q2 |

## Shared Infrastructure

| Shared Resource | Owner Unit | Consumer Units | Access Boundary |
|---|---|---|---|
| `Notify` | U7 | U2 (support sessions), U3 (unowned items), U6 and later | C7 interface from `api/src/notifications/index.ts` |
| `email.send` job and `/internal/emails/:kind/:subjectId` | U2 | U7 adds the `notification` kind | U2's internal route class |
| `freshness_overdue_organisations()` | U7 | the overdue gauge only | System role grant |
| Database, CI, deploy | U1 | Every unit | As in U1 |

## Sources
- `../nfr-design/` (logical components, security, performance, scalability, reliability).
- `inception/domain-design/components.md`, `../functional-design/functional-spec.md`, `inception/contract-design/contract-summary.md` (C3, C7).
- `infrastructure-design-questions.md` Q1, Q2 and summary.
