# CI/CD Pipeline — u9-extraction

U9 uses the existing pipeline unchanged (`.github/workflows/ci.yml`, `deploy.yml`, `release.yml`, `uptime.yml`). This file records what U9 adds to each stage and how it ships safely.

## Stages and gates

| Stage | What runs for U9 | Gate |
|---|---|---|
| Lint and format | ESLint and Prettier on `api/src/extraction/`, `worker/src/extraction/` and the touched U3, U4, U6, U8 files | any failure blocks the pull request |
| Type check | TypeScript strict across the workspace | blocks |
| Unit and integration tests | Vitest with testcontainers PostgreSQL: rules, lease and cap SQL, routes (each refusal), the handler end to end against `test/stub-model-provider.ts` (the existing in-process model stand-in; no real provider is ever called), hostile-passage test, log and dead-letter scan, isolation check including the new routes and both queues, and a test that every U9 alert line matches the uptime filter `^[a-z_]+ P[12] firing` | any failure blocks; coverage floor 80% lines |
| Upgrade test | new `db/test/migrate-u9.u9.test.ts`, modelled on `db/test/migrate-u3.u3.test.ts`: migrate to `0025_web_change_admin` with proposals, items and source versions present, then to `0026_extraction`; existing rows keep their values, new proposal columns take their defaults, RLS holds on the new tables, and the previous release's proposal and item queries still run. (`migrate --check` only checks settings and roles, so it is not the upgrade test) | blocks |
| End-to-end | new `e2e/w-extraction.u9.test.ts`, added to both invocations in `ci.yml` step 9 (self-hosted with the U8 and U19 files; hosted with `E2E_SHAPE=hosted`). The running stack in CI has no model provider, so the file proves the wiring that needs no model: a Slack-shaped push through U8's test connector creates a run that waits with reason `unavailable`, `GET /settings/ai/extraction-status` shows it to an Admin and not to a Contributor, the source text is held from U8's purge, and `/alerts` lists the U9 lines. The model path (statements to proposals, repeats, strength) is covered by the integration tests with the model stand-in. The deploy `Check` step stays on `w7` only: proving extraction on the live copy would spend its real provider's usage | blocks |
| Build images | existing `api`, `worker`, `web` images | blocks |
| Deploy (merge to `main`) | `deploy.yml` deploys to the team's live copy; `migrate` runs first (tables, RLS, the new queues), then `api` and `worker` | the health check passes before the deploy counts as done |
| Release (version tag) | `release.yml` publishes versioned images for self-hosted installs | — |

## Order and safety

1. The migration and the queue list ship together; `migrate` creates `content.backfill` before any `api` publishes to it.
2. Until the new `worker` runs, `content.changed` jobs queue up (they did already, with no consumer). pg-boss deletes jobs still waiting after its 14-day retention, so on the live copy only the last 14 days of changes are still queued; the first U9 worker reads those at the default cap, and the Settings banner shows the count. Older content is read at its document's next change or an Admin re-sync (U8); this is accepted for the team's own copy and does not arise on new installs.
3. U8's publish change (first sync to `content.backfill`, `trigger` in the payload) and U9's consumer land in the same release, so no job arrives in a shape U9 cannot read. `content.backfill` has never had a publisher, so only `content.changed` can hold jobs from before the release; its handler accepts a missing `trigger` (treated as scheduled) for those.

## Rollback

Redeploy the previous image tag (team.md). The migration is additive (new tables, a new queue, and on proposals two new columns with defaults, `unsure` false and `re_raised_from` null; source excerpts live inside the existing `sources` JSON), so the old images run against the new schema and ignore what they do not know; extraction simply stops and jobs wait in the queues until the new version returns. Proposals already raised stay as normal proposals. The pull-request "Rollback rehearsal" in `ci.yml` (main's api and worker on this change's schema, then `w7`) already covers this; U9 adds nothing to it, because the old images neither read nor write U9's tables and ignore the two new proposal columns.

## Secrets

None added. The worker's system credential and U4's model keys are unchanged.
