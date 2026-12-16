## Review

**Verdict:** READY
**Reviewer:** aidlc-architecture-reviewer-agent
**Date:** 2026-12-16
**Iteration:** 1
**Verdict Dictated:** no

### Findings

| ID | Severity | Location | Finding | Required action | Status |
|---|---|---|---|---|---|
| R-01 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u15-mcp-server/infrastructure-design/infrastructure-specification.md > What changes, Database row | The design says `mcp_read` rows land in "the existing `rate_limits` table (pruned by its existing job)". There is no such table. The table is `rate_limit_counters` (db/src/migrations/0008_rate_limits_and_operators.ts). Pruning does exist: `deleteOldCounters` in `api/src/access/rate-limits.ts`, called from `api/src/ingestion/scheduler.ts`. A developer searching for `rate_limits` finds nothing. | Rename the table to `rate_limit_counters` here, and in the NFR scalability design if it is still quoted, and name `deleteOldCounters` as the pruning job. | New |
| R-02 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u15-mcp-server/infrastructure-design/cicd-pipeline.md > `end-to-end` row | The e2e file expects organisation A to have no AI model, so that `ask` returns `unavailable`. This is a precondition on shared seeded state, and nothing in the plan checks it. The only other e2e that asserts it (`e2e/w-knowledge-query.u14.test.ts`) is not in either CI e2e invocation (ci.yml lines 211 and 272-274), so CI has never exercised the precondition. The plan also creates a Reader and a Contributor on every run, and says nothing about removing them. | Say that the e2e first reads `GET /v1/settings/ai-model` and fails with a clear message if a model is set, as the U14 e2e does. Also say the created agents are deleted through `DELETE /v1/service-accounts/{id}`, or are named per run. No AI model is needed or started, which is correct. | New |
| R-03 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u15-mcp-server/infrastructure-design/monitoring-design.md > Health and Alerts rows | The design does not mention that `.github/workflows/uptime.yml` already probes `/mcp` every 15 minutes. It makes a `search_knowledge` call on `e2e-a` with `SEED_E2E_A_AGENT_TOKEN`, and that call will now also count against `mcp_read` and the new metrics. It is the real synthetic check for `/mcp`, and it is also the route the P2 alert takes. The alert is described as going to an "on-call email", but it is a failing uptime job that notifies the tech leads. The sampler only holds in-memory windows, and probes run every 15 minutes, so a 10-minute `mcp_errors` window can clear between probes. | Name the uptime MCP probe as the availability signal and state that it must stay green after U15 (the token's agent stays a valid Reader). Reword the alert route as "uptime workflow fails, tech leads notified". Note the 15-minute probe gap against the 10-minute window as an accepted limit, or point to the persistent `/alerts` line. | New |
| R-04 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u15-mcp-server/infrastructure-design/infrastructure-specification.md > Connecting an agent | The documentation work is only half stated. `deploy/README.md` already covers connecting with the seeded token (step 5), but nothing is listed as a deliverable for the new Admin-created agent keys, the Reader and Contributor tool difference, the `ask` tool, or the `mcp_read` limit of 300 a minute. The "shown in Settings" claim has no owner in this design. Rollback is covered (previous `api` image tag, nothing to undo), and Caddy does route `/mcp` to `api` through the shared `(routes)` block in both Caddyfiles. | List the `deploy/README.md` edit as a deliverable for this unit: the example command, the roles, `ask`, the rate limit and revoking a key. Name the Settings screen and its unit, or drop the claim. | New |
| R-05 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u15-mcp-server/infrastructure-design/cicd-pipeline.md > `load-u3` row | `load-u3` runs only on pull requests, and only when a changed path matches `test/load/u3-paths.txt`. Today `api/src/mcp/` is not in that list, so the claim is right only after the planned edit. The paths use `dir/**` globbing, so the new entries must be written as `api/src/mcp/**` and `api/src/db/with-organisation.ts`. `api/src/alerts.ts` and `api/src/metrics.ts`, which U15 also edits, would not trigger it. | Write the two entries in the glob form the loop expects. State that the path-list edit is part of this unit's change. | New |

### Validation Tool Results

| Tool | Result | Interpretation |
| --- | --- | --- |
| Repo check: Caddy `/mcp` routing | `@api path /v1/* /mcp /api/auth/*` in `deploy/caddy-routes.caddy`, imported by both `deploy/Caddyfile` and `deploy/Caddyfile.hosted` | Claim confirmed |
| Repo check: uptime filter | `uptime.yml` fails on `^[a-z_]+ P[12] firing`; `alerts.ts` writes `<name> P2 firing <value>` and already has a 10-minute window helper | Claim confirmed; delivery is the uptime workflow, not email directly |
| Repo check: `rate_limits` pruning | Table is `rate_limit_counters`; `deleteOldCounters` runs from `ingestion/scheduler.ts` | Pruning exists; table name is wrong (Minor) |
| Repo check: `load-u3` trigger | Path-triggered on PRs; `u3-paths.txt` has no `api/src/mcp/**` yet | Claim valid only after the planned edit |
| Repo check: e2e runnable in CI | Both e2e invocations use seeded organisations and no AI model; `/v1/service-accounts` is Admin-only (`api/src/routes/u2.ts`); the Reader and Contributor roles exist | Runnable as planned, with the precondition note above |

### Summary

The "existing" claims mostly hold: Caddy routing, the uptime filter, the pruning job, the load-job trigger mechanism and the e2e shape all exist. The exceptions are a wrong table name and `u3-paths.txt`, which has no MCP entry yet. Only Minor gaps remain (e2e preconditions and cleanup, the existing uptime probe, the documentation deliverable), so I judge a developer could build this as written.
