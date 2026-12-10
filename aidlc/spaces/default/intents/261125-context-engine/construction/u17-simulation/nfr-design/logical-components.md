# Logical Components — U17 simulation

U17 adds no container, service or dependency (NFR12.1). It runs inside `api` and uses what is already there. This is where each NFR pattern in `security-design.md` lives. Requirement IDs are `NFRx.y` in `../nfr-requirements/`.

## Components

| Component | Where it runs | What it holds | NFRs |
|---|---|---|---|
| Simulation routes | `api` process | The three handlers, request schemas, role check, `404` rule | NFR5.1, NFR5.2, NFR5.6 |
| Sandbox store | `api`, PostgreSQL | `sandbox_sessions` and `scenario_runs` with row-level security | NFR4.1, NFR14.1 |
| Scenario runner | `api` process | Builds the set, calls U4, filters citations | NFR5.4, NFR5.5, NFR6.1, NFR10.1 |
| Conversion step | `api` process, one database transaction | Raises proposals through the proposal path, deletes the sandbox | NFR9.1, NFR10.1 |
| Expiry timer | `api` process, started from `main.ts` | Deletes expired sandboxes every 10 minutes, one organisation at a time | NFR14.1 |
| Limits | U2's `rate_limit_counters` | `assessment_preview` (shared) and `scenario_run` | NFR5.3 |
| Metrics | `api`'s metrics endpoint | Three `ce_` metrics, no organisation label | NFR13.1 |

## Failure domains and blast radius

- The AI model down affects scenarios and the assessment inside a new sandbox only; sandboxes are still made and conversions still work (NFR10.1).
- A failed conversion rolls back, so a proposal never exists without its sandbox being closed, and a sandbox is never lost without its proposals existing.
- The expiry timer failing affects only clean-up; reads still refuse expired sandboxes.
- Two `api` copies share everything through the database, so either can serve any request (NFR4.1).

## Shared resources
- The database, the rate-limit counters, U4's model call and U3's reads. Nothing new.

## Sources
- `security-design.md`, `../nfr-requirements/tech-stack-decisions.md`, `../functional-design/functional-spec.md`.
