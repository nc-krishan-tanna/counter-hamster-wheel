# Code Summary — u15-mcp-server

## What was built

- **Principal purpose (SD1).** `Principal` gains `purpose?: 'agent' | 'extraction'`; `loadPrincipal` sets it for service accounts. No migration.
- **Database deadline (PD3).** `statementTimeoutMs` (an `AsyncLocalStorage<number>`) in `with-organisation.ts`; inside its scope every `withOrganisation` transaction sets `statement_timeout` locally, so Postgres cancels a slow statement (57014) and the transaction rolls back.
- **Shared answer limit (SD4).** U14's private limit moved to `api/src/query/limit.ts` (`limitAnswer`); U14's routes and MCP `ask` call it. `LIMITS.mcpRead` (300 a minute per agent) added.
- **The `/mcp` gate (SD2).** Only agent-purpose service accounts reach the MCP server: a person's session gets 401, the extraction account and system principals 403. Each refusal is counted in the new `mcp_refused_total{reason}` and logged as `mcp_refused` without any credential.
- **Tools by role, `ask`, limits, deadline, logs (SD3, SD4, SD7, PD2, PD3, RD3, OD1).** `propose_change` is registered for Contributor agents only. New `ask` tool (question 1 to 2,000) relays U14's answer with citations (owners, sources, freshness, pending flag), search results when not answered, and no gap offer. The tool wrapper checks the 300-a-minute read limit for the three read tools, runs every tool but `ask` under a 10-second database deadline, maps 57014 to `dependency-unavailable` and anything unexpected to `internal`, passes `retryAfter`, bounds the `outcome` label (`other` for any other code) and writes one `mcp_tool` log line per call with ids, outcome and duration only. `ctx.logError` is no longer called from tools.
- **Agent list route (SD5).** `GET /v1/service-accounts` (Admin only): agent accounts only, active first then newest, at most 200, with the creator's name (Better Auth `"user"` joined inside the organisation transaction, held to the organisation), never a key. Added to `api/openapi/v1.yaml` as `listServiceAccounts`.
- **Alert (OD2).** `mcp_errors P2` fires when at least 20 MCP calls in 10 minutes have over 5% `internal` outcomes.
- **Settings → AI agents (SD6).** New `AgentsTab`: list, create (name, Reader or Contributor) with the key shown once in a dialog with a copy button, the MCP address and a Claude Code command; closing the dialog drops the key; revoke with confirmation. Empty, loading and error states.
- **Load, end-to-end, docs, contract.** MCP scenario in `test/load/u3.load.ts`; `e2e/w-mcp-server.u15.test.ts` added to both e2e invocations in CI; "Connect an AI agent" in `deploy/README.md`; C1 and C2 updated in the contract summary with a change-log entry.

## Files

Created:
- `api/src/query/limit.ts`
- `web/src/screens/settings/AgentsTab.tsx`
- `api/test/identity/principal.u15.test.ts`
- `api/test/db/statement-timeout.u15.test.ts`
- `api/test/query/limit.u15.test.ts`
- `api/test/mcp/gate.u15.test.ts`
- `api/test/mcp/tools.u15.test.ts`
- `api/test/isolation/isolation.u15.test.ts`
- `api/test/routes/service-accounts.u15.test.ts`
- `api/test/alerts.u15.test.ts`
- `web/test/screens/settings/agents.u15.test.tsx`
- `e2e/w-mcp-server.u15.test.ts`

Changed:
- `api/src/access/principal.ts`, `api/src/access/rate-limits.ts`
- `api/src/identity/services.ts`, `api/src/identity/repo.ts`, `api/src/identity/index.ts`, `api/src/u2-operations.ts`
- `api/src/db/with-organisation.ts`
- `api/src/query/routes.ts`
- `api/src/mcp/server.ts`, `api/src/app.ts`
- `api/src/metrics.ts`, `api/src/alerts.ts`
- `api/src/routes/u2.ts`, `api/openapi/v1.yaml`
- `web/src/screens/settings/SettingsPage.tsx`
- `api/test/mcp/mcp.u1.test.ts` (role-based tool list)
- `test/load/u3.load.ts`, `test/load/u3-paths.txt`
- `.github/workflows/ci.yml`
- `deploy/README.md`
- `aidlc/spaces/default/intents/261125-context-engine/inception/contract-design/contract-summary.md`

## Tests

- Unit command `npx vitest run --coverage.enabled=false u15.test`: 9 files, 45 tests, all passed (principal 3, statement timeout 3, answer limit 2, gate 7, tools 15, isolation 2, agent list 3, alert 3, web 7).
- Each layer was written test first; every Red run failed for the missing behaviour before its Green.
- Regression: `api/test/mcp/mcp.u1.test.ts` and `u14.test`: 14 files, 105 tests passed. Wider run over `api/test/http`, `api/test/lint`, `api/test/domain`, `api/test/repo`, `api/test/isolation`, `api/test/alerts*` and `web/test/screens`: 95 files, 682 tests passed.
- `npm run lint` and `npm run typecheck` pass; `scripts/check-isolation.ts` passes with `ask` in `TOOL_NAMES`.

Written but not run here (they need the full stack; CI runs them):
- `e2e/w-mcp-server.u15.test.ts`: needs the running containers behind Caddy (CI's e2e steps, self-hosted and hosted shapes).
- The MCP scenario in `test/load/u3.load.ts`: needs the 10,000-item seed and runs in the `load-u3` CI job (the job's path list now includes `api/src/mcp/**`).

## Deviations from the plan

1. **Limits passed to the MCP server as two functions, not the database handle.** The C7 lint rule forbids `api/src/mcp/**` from naming the `Db` type, so `app.ts` builds `limits.read` (the `mcpRead` limit on the account id) and `limits.answer` (`limitAnswer`) and passes them with the query service, item URL and log writer as `McpDeps`. Behaviour is as planned.
2. **The isolation test for the route is named `isolation: GET /v1/service-accounts`** (no `route` word), because that is the name `scripts/check-isolation.ts` looks for.
3. **The deadline scope keeps a tighter outer deadline.** The wrapper runs tools under `min(outer scope, 10 s)`, so a test can lower it to 200 ms through `statementTimeoutMs.run(200, …)`. Production has no outer scope, so it is 10 s.
4. **The account name on an agent proposal is checked on the owner's item page** (`GET /v1/items/{id}` lists open proposals with the proposer's name), because `GET /v1/proposals/{id}` does not resolve names today (existing behaviour, unchanged).
5. **AC4.1.3 ("an item the agent may not read") is tested with another organisation's item.** Agents read by role across their organisation; there is no narrower per-item restriction for an agent to hit.
6. **`test/load/u3-paths.txt` gains only `api/src/mcp/**`**: `api/src/db/**` and `api/src/access/**` were already listed and cover the two other named files.
7. **A refused MCP read also counts in the existing `ce_rate_limited_total{limit="mcp_read"}`**, as other limits do; one line.

## Open points

- NFR2.3 (build time under 10 ms over 1,000 builds), NFR2.4 (`tools/list` within 200 ms) and NFR10.5 (database down gives 503 at `/mcp`) have no dedicated test: the approved plan did not include them. NFR10.5 is the existing pipeline behaviour.
- NFR5.11 asks for a 256 KB body cap; the security design (SD8) and the plan keep Fastify's 1 MB default, and the test asserts 413 above 1 MB.
- The Claude Code command in the Settings dialog and the README (`claude mcp add --transport http … --header "Authorization: Bearer <key>"`) was written from knowledge; the documentation lookup was unavailable, so it was not checked against current Claude Code docs.
