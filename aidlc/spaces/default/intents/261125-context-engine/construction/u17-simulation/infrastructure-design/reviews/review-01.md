## Review

**Verdict:** READY
**Reviewer:** aidlc-architecture-reviewer-agent
**Date:** 2026-12-10T12:00:00Z
**Iteration:** 1
**Verdict Dictated:** no

### Findings

| ID | Severity | Location | Finding | Required action | Status |
|---|---|---|---|---|---|
| R-01 | Major | aidlc/spaces/default/intents/261125-context-engine/construction/u17-simulation/infrastructure-design/traceability.json > upstream_ids and coverage | NFR11.1 (tests first, 80% line coverage, CI blocks a failing merge) is defined in the Unit's NFR requirements and its traceability.json, but is absent from this file's upstream_ids and coverage. The other 13 NFRx.y ids are present. | Add NFR11.1 with status OK, targeting cicd-pipeline.md: Tests in CI (existing test job, 80% coverage, existing coverage gate). | New |
| R-02 | Major | aidlc/spaces/default/intents/261125-context-engine/construction/u17-simulation/infrastructure-design/cicd-pipeline.md > Tests in CI, Isolation check row | The pipeline says the three routes are "added to the route list". In this repo that is not a list edit. `scripts/check-isolation.ts` derives routes from `api/openapi/v1.yaml`, so the routes must be added there. It also lists organisation tables in a hard-coded `ISOLATED_TABLES` array and expects an `isolation: table <name>` test for each. The file names neither step. As written, `sandbox_sessions` and `scenario_runs` can ship with RLS but with no enforced table isolation test. The OpenAPI breaking-change step (ci.yml step 7) is also unmentioned. | State that U17 adds the three routes to `api/openapi/v1.yaml`, adds `sandbox_sessions` and `scenario_runs` to `ISOLATED_TABLES` with `isolation: table` tests, and adds `isolation: POST /v1/sandboxes...` tests under `api/test/isolation/`. Note that the OpenAPI additive check applies. | New |
| R-03 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u17-simulation/infrastructure-design/cicd-pipeline.md > Database / Tests in CI | The migration's facts match the NFR design and earlier migrations: row-level security via `enableOrganisationPolicy`, `ce_api` grants including DELETE, no `ce_worker` grant. The CI table lists no schema test that checks them, although earlier units have `db/test/*-schema` and `rls` tests. The migration also needs registering in `db/src/migrate.ts` and its typing in `db/src/schema.ts`; neither is mentioned. | Add a db schema test row (RLS on, DELETE granted to `ce_api`, nothing granted to `ce_worker`, `expires_at` index) and note the `migrate.ts` and `schema.ts` registration. | New |
| R-04 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u17-simulation/infrastructure-design/traceability.json > NFR14.1 | The NFR requires the expiry sweep to run with each organisation set in turn. The target cites only RLS and the isolation check. The sweep is covered neither in cicd-pipeline.md's tests nor in the Observability text beyond the timer start. | Add a test row (the sweep removes only expired rows, per organisation, using `activeOrganisations` and `withOrganisation` as the freshness timer does) and cite it for NFR14.1. | New |

### Validation Tool Results

| Tool | Result | Interpretation |
|---|---|---|
| Repo check: `.github/workflows/` | ci.yml, deploy.yml, release.yml exist. CI runs `npm test` with an 80% gate on real PostgreSQL, `check:isolation`, the OpenAPI check and a rollback rehearsal. deploy.yml has the `migrate --check` preflight. | The pipeline claims are true. |
| Repo check: migrations and `policy.ts` | `0021_export_imports.ts` uses `enableOrganisationPolicy` and `GRANT SELECT, INSERT, UPDATE, DELETE ... TO ce_api`. `ce_worker` gets none on earlier tables (0017, 0018). | The claimed migration pattern is consistent with the NFR design. |
| Repo check: `main.ts`, `freshness/start-timer.ts` | A timer started from `main.ts` runs every 10 minutes over `activeOrganisations` inside `withOrganisation`. | The expiry timer design is feasible with no new grant or setting. |
| Repo check: `rate-limits.ts` | `assessment_preview` is 30 per 60 s. `LIMITS` has no `scenario_run` yet. | Code work for the application; not an infrastructure gap. |
| NFR coverage diff | NFR requirements ids: 14. traceability.json: 13. NFR11.1 is missing. | Confirms the first finding. |

### Summary

The infrastructure claims hold against the repo and agree with the NFR design (DELETE grant, 10-minute timer, no `ce_worker` grant, no new container). Two Major gaps remain, at the limit for READY: NFR11.1 is missing from traceability, and the isolation wiring (OpenAPI document and `ISOLATED_TABLES`) is described inaccurately. Both are small edits and neither blocks implementation.
