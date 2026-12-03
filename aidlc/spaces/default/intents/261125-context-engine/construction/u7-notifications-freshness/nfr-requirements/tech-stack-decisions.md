# Tech Stack Decisions — U7 notifications and freshness

Everything U7 needs is already in the project; it adds no dependency.

| ID | Decision | Rationale |
|---|---|---|
| NFR11.1 | Tests first, 80% line coverage, CI blocks the merge; Vitest with real PostgreSQL through testcontainers, Mailpit as the email catcher | Team practice (NFR11); same as U1 to U5 |
| NFR12.1 | TypeScript in `api` (routes, Notify, the daily check in `api`'s job runner, started by a timer in `api`) and `worker` (email sending); no new container, image, port, volume or secret | Same as U3 to U5; the work is database reads and writes, no gain from Rust. Keeps all parts in the existing containers (NFR12) |
| NFR12.2 | Fastify routes, Kysely queries under `withOrganisation`, pg-boss for the daily job (U2's C3 queue; pg-boss's own cron is off in this project), U2's `Mailer` for email, prom-client for metrics | All already used; proven libraries, per the project rule |
| NFR15.1 | U7's data lives in the same PostgreSQL database and region as every other table | No new store (NFR15) |

## Alternatives considered

- **A separate notification service or third-party notification platform**: rejected; one email channel and an inbox do not justify another moving part, and the project already has a mail provider.
- **pg-boss cron schedule**: rejected; the project runs pg-boss with `schedule: false`, and a cron job carries no organisation, which C3 requires. A timer plus the job's idempotency key gives one job per organisation per day across restarts and copies.
- **Cron in the container**: rejected; it adds a moving part and does not know the organisations.

## Sources
- `nfr-requirements-questions.md` (carried-in points).
- `aidlc/spaces/default/memory/team.md` Testing Posture, Code Style.
- `inception/requirements-analysis/requirements.md` NFR11, NFR12, NFR15.
