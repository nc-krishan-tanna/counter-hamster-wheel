## Review

**Verdict:** READY
**Reviewer:** aidlc-architecture-reviewer-agent
**Date:** 2026-12-08T12:00:00Z
**Iteration:** 1
**Verdict Dictated:** no

### Findings

| ID | Severity | Location | Finding | Required action | Status |
|---|---|---|---|---|---|
| R-01 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u11-connector-microsoft/infrastructure-design/cicd-pipeline.md > Tests in CI, "Database tests" row | The row lists only new 0019 checks. An existing database test, `db/test/ingestion-schema.u8.test.ts` ("ingestion_push_target answers organisation, connection and kind only"), runs `SELECT * FROM ingestion_push_target($1)` and asserts the row equals exactly `{ organisation_id, connection_id, kind_id }`. The recreated function also returns `pending boolean` (security-design.md, U8 push changes, item 1), so this test fails as soon as 0019 lands. The same file's `token_hash NOT NULL` expectations may also need a look. The design says U8's suites get tests but does not name this change. | Add to the row that the U8 database test is updated for the extra `pending` column, and that the nullable `token_hash` and the unique `pending_token_hash` are covered there. | New |
| R-02 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u11-connector-microsoft/infrastructure-design/cicd-pipeline.md > Deploy and release; Rollback | The rollback claim is plausible against the built code: `repo.ts` selects columns by name, `push-intake.ts` reads `organisation_id`, `connection_id` and `kind_id` by name, the function keeps its name, argument and grants, and `deploy/README.md` documents `--no-deps web api worker` so the older migrator never runs. But the design says deploy is "unchanged" and never mentions that `ci.yml` already has a "Rollback rehearsal" step (this change's `migrate`, then main's api and worker images, then `e2e/w7.u1.test.ts`). That step is the real gate for the claim and covers it only with a fresh install: no row with a null `token_hash` and no pending-only row exists, and the older Google code could match a pending token through the new function. | Name the rehearsal step as the gate. State that it does not exercise a row with a null `token_hash`. Either add a database or API test with such a row, run against the older `api/src/ingestion` selects, or record it as an accepted gap. Note that after rollback an older Google push route treats a pending-only match as active, which is harmless because its sealed secret is null. | New |
| R-03 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u11-connector-microsoft/infrastructure-design/cicd-pipeline.md > Build | The install claim is true: `api` and `worker` depend on `@ce/connectors`, and their images run `npm ci --omit=dev --workspace <name>`, so exact `dependencies` pins in `connectors/package.json` are installed. But `@types/html-to-text` is left as "checks that it is needed" with no outcome, and `connectors/package.json` currently has no `devDependencies`, so where the types pin goes is undecided. Also, `npm ci` fails on a lockfile mismatch only when the lockfile is out of step, not on a missing exact pin. | Decide where the types package is pinned (root `devDependencies`, as the other `@types/*` are, or the workspace), and add a check, for example a test or script, that fails if either runtime dependency carries `^` or `~`. | New |

### Validation Tool Results

| Tool | Result | Interpretation |
|---|---|---|
| Existence check: `npm run lint`, `typecheck`, `test`, `check:isolation`, `check:connector-docs`, and the gitleaks step | All exist in `package.json` and `ci.yml` | The named gates are real |
| Vitest projects | `db`, `api`, `worker`, `connectors`, `web` exist in `vitest.config.ts`; the 80% floors for `connectors`, `api` and `worker` are set | A database test project exists (the "existing `db` project"). The coverage claim holds |
| ESLint config | `eslint.config.*` has a `connectors/src/**` block and a `connectors/src/google/**` block | The pattern for a Microsoft block is in place |
| Traceability (27 upstream ids vs coverage rows) | All 27 appear once, each OK with a real section target or N/A with a reason | Complete and honest. Not re-run by the engine tool |
| Rollback path | Cross-read against `deploy/README.md`, `ci.yml` rehearsal, `repo.ts`, `push-intake.ts`, `0018_ingestion.ts` | Plausible. See the rollback finding above for the coverage gap |

### Summary

The design matches the built pipeline: the gates, test projects, install path and rollback route are real, and the traceability is complete. Three Minor gaps: the existing U8 database test that the new `pending` column breaks is not named, the existing rollback rehearsal is not cited as the gate (and does not test a null-`token_hash` row), and the dependency pin and `@types` handling is loose.
