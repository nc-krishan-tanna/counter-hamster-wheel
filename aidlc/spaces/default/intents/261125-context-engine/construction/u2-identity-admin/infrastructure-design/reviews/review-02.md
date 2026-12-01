## Review

**Verdict:** READY
**Reviewer:** aidlc-architecture-reviewer-agent
**Date:** 2026-11-30T11:30:16Z
**Iteration:** 2
**Verdict Dictated:** no

### Findings

| ID | Severity | Location | Finding | Required action | Status |
|---|---|---|---|---|---|
| R-01 | Major | aidlc/spaces/default/intents/261125-context-engine/construction/u2-identity-admin/infrastructure-design/monitoring-design.md > Alerts (closing paragraph) and Metrics & KPIs | The design says alerts are evaluated by "U1's setup (the uptime workflow scraping `/metrics` through the private path the VM exposes to it)". The existing `.github/workflows/uptime.yml` only calls `/healthz` and an MCP `search_knowledge` call, and U1's spec says Caddy never routes the health or metrics paths. No scrape of `/metrics` and no threshold evaluation exists, so the sign-in failure, access-check latency and email dead-letter alerts (and every threshold in the metrics table) have nothing that fires them. | Name a concrete mechanism that reads `/metrics` and evaluates thresholds (for example a step in the uptime workflow reaching a private path, or a small check on the VM) and state it as new work in this unit, or reduce the alerts to what the existing probes can detect. | Resolved (reviewer) |
| R-02 | Major | aidlc/spaces/default/intents/261125-context-engine/construction/u2-identity-admin/infrastructure-design/cicd-pipeline.md > Migrate, Deploy (hosted), Secrets; infrastructure-specification.md > Infrastructure Services (PostgreSQL, Secrets) | The live copy is already bootstrapped. U2 needs the `ce_system` role created once by hand in Supabase, new required `.env` values on the VM (`DATABASE_URL_SYSTEM`, `BETTER_AUTH_OPERATOR_SECRET`, `MAIL_PROVIDER_API_KEY`, `MAIL_FROM_ADDRESS`), and the `SECURITY DEFINER` functions grant `EXECUTE` to a role that must already exist when `migrate` runs. The pipeline has no step or ordering for these. The first merge would fail `migrate` or make `api` refuse to start, and the failed health check would trigger rollback on every deploy until someone acts. | Add a prerequisite sequence for the hosted live copy (re-run bootstrap SQL for the new role, add `.env` keys, then merge) and have the deploy job check for it, or make `migrate` tolerate a missing role with a clear error before `api` changes. | Resolved (reviewer) |
| R-03 | Major | aidlc/spaces/default/intents/261125-context-engine/construction/u2-identity-admin/infrastructure-design/infrastructure-specification.md > Infrastructure Services (PostgreSQL) and IaC approach | The self-hosted `ce_system` role is created in the `postgres` container's init script. U1's spec says that script runs only on first start. An existing self-hosted install upgrading to U2 keeps its data volume, so the script never runs, `ce_system` is missing, and Tenancy's lookups and `DATABASE_URL_SYSTEM` fail. The same gap applies to the grants on the three insert-only tables. | Specify the upgrade path for existing self-hosted installs: either `migrate` creates the role and grants when run with sufficient rights, or `deploy/README.md` and the release notes give an explicit one-off upgrade step that `api` checks for at start. | Resolved (reviewer) |
| R-04 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u2-identity-admin/infrastructure-design/monitoring-design.md > SLIs / SLOs | The "Password sign-in success" SLO claims measurement by "deploy and uptime checks". `cicd-pipeline.md` adds a password sign-in only to the deploy health check. The existing `uptime.yml` has no password sign-in step, so the 30-day figure has no data source between deploys. | Add a password sign-in probe to the uptime workflow, or restate the SLI as measured on deploys only. | Resolved (reviewer) |
| R-05 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u2-identity-admin/infrastructure-design/cicd-pipeline.md > Secrets in CI/CD | The text says a new GitHub Actions secret holds the test organisation's password. `deploy.yml` already carries `SEED_E2E_A_OWNER_PASSWORD` and `SEED_E2E_A_CONTRIBUTOR_PASSWORD`. | Name which existing secret the new health check reuses instead of implying a new one. | Resolved (reviewer) |
| R-06 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u2-identity-admin/infrastructure-design/infrastructure-specification.md > Infrastructure Services > PostgreSQL | The self-hosted upgrade command runs `docker compose run --rm postgres-admin`, but U1's infrastructure specification defines no `postgres-admin` service and U2 does not add one. | Name the Compose service that carries the `psql` client and `/deploy` mount, and add it to the IaC list. Alternatively, use `docker compose exec postgres psql`. | New |
| R-07 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u2-identity-admin/infrastructure-design/monitoring-design.md > How alerts are evaluated | The `/alerts` read runs `wget` inside the `api` container, and the design does not say the image ships `wget`. Self-hosted installs have no consumer for `/alerts`, since the polling is GitHub-only. | Confirm `wget` or an equivalent is in the `api` image, or use `node -e fetch`. State that self-hosters read `/alerts` themselves. | New |

> R-01 Reviewer note: monitoring-design.md now names a mechanism: `api` keeps rolling windows and serves `/alerts` on the private network, and `uptime.yml` reads it over SSH every 15 minutes and fails on P1 or P2. The deploy SSH key and host key secrets exist in deploy.yml (DEPLOY_SSH_KEY, DEPLOY_KNOWN_HOSTS). The 15-minute polling interval and the in-memory windows are recorded as a shortcut.

> R-02 Reviewer note: cicd-pipeline.md "First deploy of U2 to an existing copy" sets the order: upgrade SQL and `.env` values first, then a `migrate --check` preflight that leaves the running copy untouched, then migrate, then api and worker.

> R-03 Reviewer note: infrastructure-specification.md > PostgreSQL adds an idempotent `deploy/upgrade-u2.sql` for both shapes, and `migrate` stops before changing anything if `ce_system` is missing.

> R-04 Reviewer note: The sign-in SLI now defines a password sign-in probe added to `uptime.yml` plus the deploy check.

> R-05 Reviewer note: cicd-pipeline.md names the reused `SEED_E2E_A_OWNER_PASSWORD`, which exists in deploy.yml.

### Validation Tool Results

| Tool | Result | Interpretation |
|---|---|---|
| sensor-traceability (infrastructure-design) | pass: true, no gaps, orphans or invalid entries | Traceability is complete. |

### Summary

All five prior findings are fixed with concrete mechanisms, and the first-deploy ordering and the alert evaluation path now trace end to end. Two Minor gaps remain (the `postgres-admin` service and `wget` in the image), and neither blocks implementation.
