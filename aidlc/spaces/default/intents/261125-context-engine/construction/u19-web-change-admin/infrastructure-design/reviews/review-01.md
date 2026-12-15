**Verdict:** NOT-READY
**Reviewer:** aidlc-architecture-reviewer-agent
**Iteration:** 1
**Verdict Dictated:** no

### Review

### Findings

| ID | Severity | Location | Finding | Required action | Status |
|---|---|---|---|---|---|
| R-01 | Critical | aidlc/spaces/default/intents/261125-context-engine/construction/u19-web-change-admin/infrastructure-design/infrastructure-specification.md > Database migration, "Index: dead letters" | The migration indexes "the job queue's dead-letter rows" on `(organisation_id, failed_at desc, id)`. No such table or columns exist. Dead letters are rows in pg-boss's own `pgboss.job` table, in queues named `<type>.dead` (db/src/queues.ts `deadLetterQueue`). The organisation is read from `data->>'organisationId'` (api/src/jobs/job-queue.ts `findDeadLetter`), and there is no `organisation_id` or `failed_at` column. The migration as written cannot run, and the NFR4.2 plan test for `GET /dead-letters` cannot pass. | Name the real table and columns. Either add an expression index on `pgboss.job` (for example `((data->>'organisationId'), name, created_on desc, id)`, restricted to names ending `.dead`), or record that `GET /dead-letters` pages through the existing job-queue module and that migration 0025 does not touch pg-boss's schema. State who owns that schema and how a pg-boss upgrade keeps the index. | New |
| R-02 | Major | .../infrastructure-design/infrastructure-specification.md > Database migration, "Index: invitations" | The index uses `sent_at`, but `invitations` (db/src/migrations/0006_identity.ts) has `created_at` and `expires_at` and no `sent_at`. The migration would fail. | Use `created_at`, or add the column deliberately in this migration. Confirm that the plan test's query orders by the same column. | New |
| R-03 | Major | .../infrastructure-design/infrastructure-specification.md > Database migration, "Organisation settings columns" and "Backfill" | `setup_completed_at` already exists on `organisations` (0005_tenancy.ts), and `ce_api` already has an UPDATE grant on it (0009). The design adds a second `setup_completed_at` to "organisation settings" and backfills it, which creates two sources of truth for first-run state. It also never says which table `setup_step` goes on. | Reuse `organisations.setup_completed_at` and add only `setup_step`. Name the table for each column, and either say why the backfill is needed or drop it if the column already carries the state. | New |
| R-04 | Major | .../infrastructure-design/infrastructure-specification.md > Database migration, "Index: directory" | The design says "people", but there is no people table. People are the better-auth `"user"` table (quoted identifier, `organisation_id text`, `name`). Groups are in `groups` with a unique index on `(organisation_id, name)`. An index on `lower(name)` also needs a `text_pattern_ops` operator class, or it does not serve `LIKE 'prefix%'` under a non-C collation. | Name the `"user"` and `groups` tables. Specify the operator class and the `(organisation_id, lower(name) text_pattern_ops)` shape. Say whether the existing `UNIQUE (organisation_id, name)` makes the groups index redundant. | New |
| R-05 | Major | .../infrastructure-design/cicd-pipeline.md > Checks table, "Format, lint, typecheck" | The row calls the ESLint `no-console` rule in `web/src` "existing", and it enforces NFR6.2 (no browser telemetry). `eslint.config.js` contains no `no-console` rule, so nothing enforces this today. | Add the rule to `eslint.config.js` as a U19 change, scoped to `web/src`, and list it in the specification. | New |
| R-06 | Minor | .../infrastructure-design/infrastructure-specification.md > Caddy, item 2 | The page fallback is correct for `/v1/*`, `/mcp`, `/api/auth/*`, `/healthz` and the private paths in `(routes)`: they are handled before it. The operator block in Caddyfile.hosted has no `/healthz` handle of its own, so there `/healthz` would answer with the page. The CI row says `/healthz` returns 200 on the organisation address only. | Add a test that the operator address returns the API 404 for an unknown `/operator/x`. Say that the operator address has no `/healthz` and that the fallback there is intended. | New |
| R-07 | Minor | .../infrastructure-design/infrastructure-specification.md > Database migration (heading) | The file name `0025_web_change_admin.ts` follows 0024 on this branch. Other in-flight units may claim 0025 first. | Confirm the number at merge time, or add a CI step that fails on a duplicate migration number. | New |

### Validation Tool Results

| Tool | Result | Interpretation |
|---|---|---|
| Repository spot-checks (migrations 0001 to 0024, Caddyfile.hosted, caddy-routes.caddy, rate-limits.ts, ci.yml, eslint.config.js, vitest.config.ts) | Dead-letter table, `sent_at` and the duplicate `setup_completed_at` do not match the repository. The `no-console` rule is absent. | Confirms the findings above. The Caddy handle order, the existing LIMITS style, the bare and operator route classes, and the Vitest 80% coverage thresholds are consistent with the design. |

### Summary

The Caddy, image, rate-limit and rollback parts match the repository. Migration 0025 does not: it indexes a dead-letter table that does not exist, a `sent_at` column that does not exist, and a people table that is really `"user"`. It also duplicates `setup_completed_at`. The `no-console` CI claim is also unbacked. Fix these before code generation.
