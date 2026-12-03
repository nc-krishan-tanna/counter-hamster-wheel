# CI/CD Pipeline — U7 notifications and freshness

U7 uses the pipeline U1 and U2 set up (`.github/workflows/ci.yml`, `deploy.yml`, `release.yml`, `uptime.yml`). This file lists what U7 adds.

## Stage to gate

| Stage | What U7 adds | Gate |
|---|---|---|
| Lint and type check | Freshness imports Notifications only through its `index` (C7 boundary rule) | Failure blocks |
| Unit and integration tests | U7's tests, tests first, 80% line floor: Notify's checks and same-day key, the daily check (concurrent runs, truncation and follow-ups, email cap, archived items), confirmations, the stale-and-due list, inbox and preferences, the overdue gauge, the U2 and U3 call sites now hitting the real Notify, and Mailpit receiving a `notification` email | Failure blocks |
| Isolation harness | One isolation test per new route, for the `freshness.daily-check` job and for the `notification` email kind (U2's harness) | Missing test blocks |
| Log scan | The NFR6.1 test that reads captured log lines for titles, addresses and provider text | Failure blocks |
| Migrate and deploy | No change: U7's migration is additive and run by `migrate` before `api` starts; `migrate` creates the new queue | As in U1 and U2 |
| Alert line test | `alerts.ts` tests: `freshness_check_overdue` is `ok` at 0, `firing` above 0, and `firing` when `sys` exists but the gauge has no sample | Failure blocks |
| Uptime | The workflow reads the new `freshness_check_overdue` line from `/alerts` with no change to the workflow | As in U2 |

No load test: U7 sets no speed target before the MVP and has no path in `test/load/`.

## Rollback

Redeploy the previous image tag. The migration only adds tables, a function and a queue; the previous image ignores them. Queued `freshness.daily-check` jobs wait in their queue until U7 is redeployed, and queued `notification` emails fail in the old worker as an unknown kind and dead-letter, where they can be retried after the redeploy (the dead-letter alert fires; the tech lead who rolled back retries them). The existing rollback rehearsal in `ci.yml` (previous image against the new schema) proves the previous image still runs.

## Secrets

None added. CI uses Mailpit and generated test values, as before.

## Release notes

The release that ships U7 tells self-hosters that the first daily check reminds about every item already stale (Q1).

## Sources
- `../../u2-identity-admin/infrastructure-design/cicd-pipeline.md`, `.github/workflows/`.
- `../nfr-design/security-design.md`, `../nfr-design/reliability-design.md`.
- `infrastructure-design-questions.md` Q1, Q2 and summary.
