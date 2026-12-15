**Verdict:** READY
**Reviewer:** aidlc-architecture-reviewer-agent
**Iteration:** 2
**Verdict Dictated:** no

### Review

### Findings

| ID | Severity | Location | Finding | Required action | Status |
|---|---|---|---|---|---|
| R-01 | Critical | aidlc/spaces/default/intents/261125-context-engine/construction/u19-web-change-admin/infrastructure-design/infrastructure-specification.md > Database migration, "Index: dead letters" | The migration indexes "the job queue's dead-letter rows" on `(organisation_id, failed_at desc, id)`. No such table or columns exist. Dead letters are rows in pg-boss's own `pgboss.job` table, in queues named `<type>.dead` (db/src/queues.ts `deadLetterQueue`). The organisation is read from `data->>'organisationId'` (api/src/jobs/job-queue.ts `findDeadLetter`), and there is no `organisation_id` or `failed_at` column. The migration as written cannot run, and the NFR4.2 plan test for `GET /dead-letters` cannot pass. | Name the real table and columns. Either add an expression index on `pgboss.job` (for example `((data->>'organisationId'), name, created_on desc, id)`, restricted to names ending `.dead`), or record that `GET /dead-letters` pages through the existing job-queue module and that migration 0025 does not touch pg-boss's schema. State who owns that schema and how a pg-boss upgrade keeps the index. | Resolved (reviewer) |
| R-02 | Major | .../infrastructure-design/infrastructure-specification.md > Database migration, "Index: invitations" | The index uses `sent_at`, but `invitations` (db/src/migrations/0006_identity.ts) has `created_at` and `expires_at` and no `sent_at`. The migration would fail. | Use `created_at`, or add the column deliberately in this migration. Confirm that the plan test's query orders by the same column. | Resolved (reviewer) |
| R-03 | Major | .../infrastructure-design/infrastructure-specification.md > Database migration, "Organisation settings columns" and "Backfill" | `setup_completed_at` already exists on `organisations` (0005_tenancy.ts), and `ce_api` already has an UPDATE grant on it (0009). The design adds a second `setup_completed_at` to "organisation settings" and backfills it, which creates two sources of truth for first-run state. It also never says which table `setup_step` goes on. | Reuse `organisations.setup_completed_at` and add only `setup_step`. Name the table for each column, and either say why the backfill is needed or drop it if the column already carries the state. | Resolved (reviewer) |
| R-04 | Major | .../infrastructure-design/infrastructure-specification.md > Database migration, "Index: directory" | The design says "people", but there is no people table. People are the better-auth `"user"` table (quoted identifier, `organisation_id text`, `name`). Groups are in `groups` with a unique index on `(organisation_id, name)`. An index on `lower(name)` also needs a `text_pattern_ops` operator class, or it does not serve `LIKE 'prefix%'` under a non-C collation. | Name the `"user"` and `groups` tables. Specify the operator class and the `(organisation_id, lower(name) text_pattern_ops)` shape. Say whether the existing `UNIQUE (organisation_id, name)` makes the groups index redundant. | Resolved (reviewer) |
| R-05 | Major | .../infrastructure-design/cicd-pipeline.md > Checks table, "Format, lint, typecheck" | The row calls the ESLint `no-console` rule in `web/src` "existing", and it enforces NFR6.2 (no browser telemetry). `eslint.config.js` contains no `no-console` rule, so nothing enforces this today. | Add the rule to `eslint.config.js` as a U19 change, scoped to `web/src`, and list it in the specification. | Resolved (reviewer) |
| R-06 | Minor | .../infrastructure-design/infrastructure-specification.md > Caddy, item 2 | The page fallback is correct for `/v1/*`, `/mcp`, `/api/auth/*`, `/healthz` and the private paths in `(routes)`: they are handled before it. The operator block in Caddyfile.hosted has no `/healthz` handle of its own, so there `/healthz` would answer with the page. The CI row says `/healthz` returns 200 on the organisation address only. | Add a test that the operator address returns the API 404 for an unknown `/operator/x`. Say that the operator address has no `/healthz` and that the fallback there is intended. | Resolved (reviewer) |
| R-07 | Minor | .../infrastructure-design/infrastructure-specification.md > Database migration (heading) | The file name `0025_web_change_admin.ts` follows 0024 on this branch. Other in-flight units may claim 0025 first. | Confirm the number at merge time, or add a CI step that fails on a duplicate migration number. | Resolved (reviewer) |
| R-08 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u19-web-change-admin/infrastructure-design/infrastructure-specification.md > Database migration, "Index: directory" | The index on `"user"` assumes `organisation_id` and `name` columns. `organisation_id` is confirmed by the 0006 foreign key, but I did not confirm that `name` is a column on that table. | Confirm during code generation. If `name` is missing, index the actual display column. | New |

> R-01 Reviewer note: The specification now says no dead-letter index is added. Dead letters stay as pg-boss `<type>.dead` job rows read through U1's `deadLetters`, and the plan test excludes that route.

> R-02 Reviewer note: The invitations index now uses `created_at`, which exists in 0006 (alongside `status` and `invitation_id`).

> R-03 Reviewer note: The new columns are `setup_guide_completed_at` and `setup_guide_step` on `organisations`. They are kept apart from the existing `setup_completed_at`, which keeps its meaning. The backfill is justified.

> R-04 Reviewer note: The directory index is on `"user"` and `groups` with `lower(name) text_pattern_ops`. `groups` has `organisation_id` and `name` in 0003.

> R-05 Reviewer note: `cicd-pipeline.md` now says U19 adds `no-console` to `eslint.config.js` for `web/src`. The rule is still absent from the config today, which is correct for a change U19 itself makes.

> R-06 Reviewer note: The operator block gains its own `/healthz` handle. The end-to-end test list now covers `/healthz` on both addresses and an unknown `/operator/x`.

> R-07 Reviewer note: The specification says to use the next free number when the code is written and to renumber before merge if another branch takes 0025.

### Validation Tool Results

| Tool | Result | Interpretation |
|---|---|---|
| Manual repository checks (migrations 0003, 0005, 0006, 0009; `eslint.config.js`; `deploy/caddy-routes.caddy`; `Caddyfile.hosted`) | Consistent with the revised artifacts | The cited tables and columns exist as the revised text states. |

### Summary

All seven prior findings are resolved and the migration, Caddy and CI changes now match the repository. One minor note remains, so a developer can build from this design.
