# Code Generation Plan — u15-mcp-server

## Summary

- Builds: the `ask` MCP tool, tool lists by role, the agent-only `/mcp` gate, per-agent read limits, a 10 s database deadline for tools, outcome-bounded metrics and the `mcp_errors` alert, the agent list route, and the "AI agents" section in Settings
- Touches: `api/src/mcp/server.ts`, `api/src/app.ts`, `api/src/identity/services.ts` and `repo.ts`, `api/src/access/principal.ts` and `rate-limits.ts`, `api/src/db/with-organisation.ts`, `api/src/query/limit.ts` (new) and `routes.ts`, `api/src/metrics.ts`, `api/src/alerts.ts`, `api/src/routes/u2.ts`, `api/openapi/v1.yaml`, `web/src/screens/settings/AgentsTab.tsx` (new), `test/load/`, `e2e/w-mcp-server.u15.test.ts`, `deploy/README.md`, the contract summary
- Tests: about 60, written first: ~8 for the deadline helper and principal, ~30 MCP and route integration tests (roles, limits, refusals, isolation, logs), ~6 alert and metrics unit tests, ~10 web tests with an accessibility check, one end-to-end file and one load scenario

Stories: US2.11 (AC2.11.1 to AC2.11.3), US4.1 (AC4.1.1 to AC4.1.3). No new table, column or migration.

Test command (all steps): `export PATH="$HOME/.docker/bin:$PATH" && npx vitest run --coverage.enabled=false u15.test` (runner already in place; brownfield).

## Steps

### Step 1: Runner check
- [x] Run the unit command with no `u15` files yet and confirm Vitest starts and reports no tests (runner ready). Story: all.

### Step 2: Principal carries the account's purpose (SD1; AC2.11.3, BR1.3)
- [x] Red: `api/test/identity/principal.u15.test.ts` — `loadPrincipal` for an agent account returns `purpose: 'agent'`, for the extraction account `purpose: 'extraction'`, for a user no `purpose`.
- [x] Green: `Principal` type gains optional `purpose?: 'agent' | 'extraction'` (`api/src/access/principal.ts`); `loadPrincipal` in `api/src/identity/services.ts` sets it from `repo.getServiceAccount`.
- [x] Refactor with tests green.

### Step 3: Database deadline helper (PD3; NFR2.5)
- [x] Red: `api/test/db/statement-timeout.u15.test.ts` — inside `statementTimeoutMs.run(200, …)` a `pg_sleep(1)` in `withOrganisation` fails with SQLSTATE `57014` and the transaction's insert is rolled back; outside the scope the same call is not limited; `readOnly` still works first.
- [x] Green: `api/src/db/with-organisation.ts` exports `statementTimeoutMs = new AsyncLocalStorage<number>()`; `withOrganisation` runs `SELECT set_config('statement_timeout', $ms, true)` after the organisation setting when the store has a value.
- [x] Refactor with tests green.

### Step 4: Shared answer limit (SD4; BR2.2)
- [x] Red: `api/test/query/limit.u15.test.ts` — `limitAnswer` allows 60 then throws `rate-limited` with `retryAfter`; U14's route tests stay green.
- [x] Green: move U14's private `limit` from `api/src/query/routes.ts` to `api/src/query/limit.ts` (`limitAnswer(db, principal)`); routes call it. Add `LIMITS.mcpRead = { name: 'mcp_read', windowSeconds: 60, max: 300 }` to `api/src/access/rate-limits.ts`.
- [x] Refactor with tests green.

### Step 5: The `/mcp` gate (SD2; NFR5.2 to NFR5.4, NFR13.3)
- [x] Red: `api/test/mcp/gate.u15.test.ts` — no key, unknown key, revoked key, a person's session → 401; extraction account and the worker system token → 403; other organisation's address → 404; suspended organisation → 403 `organisation-suspended`; agent key → 200; `mcp_refused_total` counts `unauthenticated` and `not-agent`; one `mcp_refused` log line per refusal with no key text; a 1.1 MB body → 413.
- [x] Green: in the `/mcp` route of `api/src/app.ts`, refuse non-service-account principals (401) and `purpose !== 'agent'` (403), counting and logging each; add `mcpRefused` counter to `api/src/metrics.ts`.
- [x] Refactor with tests green.

### Step 6: Tools by role, `ask`, limits, deadline, logs (SD3, SD4, SD7, PD2, PD3, RD3, OD1; AC2.11.1 to AC2.11.3, AC4.1.1 to AC4.1.3)
- [x] Red: `api/test/mcp/tools.u15.test.ts` —
  - Reader `tools/list` = `search_knowledge`, `get_item`, `get_item_links`, `ask`; Contributor also `propose_change` (AC2.11.3).
  - Reader `propose_change` → `isError: true`, text contains `not found`, proposal count unchanged (AC2.11.3, AC2.11.2).
  - Contributor `propose_change` → pending proposal with origin `ai-agent` and the account name; item unchanged until approved (AC2.11.1, AC2.11.2).
  - `search_knowledge` and `get_item` return the approved rule with owner and source within 5 s (AC4.1.1); a pending change is listed as "not yet approved" (AC4.1.2); a restricted item is `not-found` (AC4.1.3).
  - `ask` with a fake gateway → `answered` with citations (owners, sources, freshness, pending flag); gateway failing → `unavailable` with search results, not `isError` (NFR10.1); no-match carries no gap offer.
  - `ask` over the shared limit → `isError` `rate-limited` with `retryAfter`; the 301st read call in a minute for one agent → `rate-limited`; another agent still allowed.
  - A read handler held past the deadline (scope lowered to 200 ms in test) → `isError` `dependency-unavailable`.
  - An unexpected error → `isError` `internal`, log line has the error class only.
  - Each call writes one `mcp_tool` log line with tool, account, organisation, outcome, duration; a scan finds no question, search words or item text.
  - `mcp_tool_duration_seconds` outcome is one of `ok`, `rate-limited`, `forbidden`, `not-found`, `validation-failed`, `dependency-unavailable`, `internal`, `other`.
- [x] Green: in `api/src/mcp/server.ts` — register `propose_change` only for Contributors; add `ask` (zod `question` 1..2000) calling `limitAnswer` then `knowledgeQuery.answer(principal, { question }, itemUrl)`; `hitLimit(db, LIMITS.mcpRead, principal.id)` before read tools; wrapper runs non-`ask` handlers in `statementTimeoutMs.run(10_000, …)`, maps `57014` → `dependency-unavailable`, bounds outcome, adds `retryAfter`, writes the log line and removes `ctx.logError`; `TOOL_NAMES` gains `ask`; `handleMcpRequest` receives `db` and `knowledgeQuery` (already passed) and the item URL.
- [x] Refactor with tests green. Update `api/test/mcp/mcp.u1.test.ts` ("exactly the three U1 tools") to the role-based lists.

### Step 7: Isolation (SD9, SD5; NFR14.1, NFR14.2)
- [x] Red: `api/test/isolation/isolation.u15.test.ts` — `isolation: tool ask` (an agent of organisation A never cites B's items) and `isolation: route GET /v1/service-accounts`.
- [x] Green: passes once Steps 6 and 8 are in; `scripts/check-isolation.ts` passes with `ask` in `TOOL_NAMES`.

### Step 8: Agent list route (SD5; BR4.1, NFR5.7)
- [x] Red: `api/test/routes/service-accounts.u15.test.ts` — Admin gets agent accounts only (not the extraction account), active first then newest, with creator name, no `token` field, at most 200; Approver, Contributor, Reader and a service account get 403.
- [x] Green: `listServiceAccounts` in `api/src/identity/services.ts` (`inOrg`; join `"user"` on id and `organisation_id`); `GET /service-accounts` with `signedIn('get', '/service-accounts', 'admin')` in `api/src/routes/u2.ts`; `api/openapi/v1.yaml` gains the operation `listServiceAccounts`.
- [x] Refactor with tests green.

### Step 9: Alert (OD2; NFR13.4)
- [x] Red: `api/test/alerts.u15.test.ts` — with a fake registry: 30 calls, 2 internal over 10 minutes → `mcp_errors P2 firing`; 10 calls all internal → no alert (below 20); 100 calls, 4 internal → no alert.
- [x] Green: `Sample` gains `mcpCalls`, `mcpInternal`, summed across all `mcp_tool_duration_seconds_count` series in `take()`; rule `mcp_errors` in `api/src/alerts.ts`.
- [x] Refactor with tests green.

### Step 10: Settings → AI agents (SD6; BR4.1, BR4.2, NFR5.10)
- [x] Red: `web/test/screens/settings/agents.u15.test.tsx` — Admin sees the section, others don't; list shows name, role, status, creator, created date; create with name and role shows the key once with copy button, the MCP address and a Claude example; closing the dialog clears the key and it is not in the list query data; `localStorage` and `sessionStorage` stay empty; revoke asks to confirm and shows the agent deactivated; empty and error states; axe check on each state.
- [x] Green: `web/src/screens/settings/AgentsTab.tsx` added to the Settings tabs (`SettingsPage.tsx`), using the existing form components and API client.
- [x] Refactor with tests green.

### Step 11: Load scenario (PD5)
- [x] `test/load/u3-paths.txt` gains `api/src/mcp/**`, `api/src/db/with-organisation.ts`, `api/src/access/rate-limits.ts`; `test/load/u3.load.ts` gains the MCP scenario (20 agents × 270 `search_knowledge` calls a minute for 2 minutes; p95 < 1 s, no 5xx, no `rate-limited`).

### Step 12: End-to-end (cicd-pipeline)
- [x] `e2e/w-mcp-server.u15.test.ts`: confirms no AI model is set (`GET /v1/settings/ai-model`); Admin creates a Reader and a Contributor agent with run-unique names; each lists tools over `/mcp`; Contributor proposes a change and it is pending in the owner's inbox; Reader's propose is refused; `ask` returns `unavailable` with search results; both agents revoked; a revoked key gets 401. Added to both e2e invocations in `.github/workflows/ci.yml`.

### Step 13: Docs and contract
- [x] `deploy/README.md`: "Connect an AI agent" (address, header, Claude Code command, revoke).
- [x] `inception/contract-design/contract-summary.md`: C2 `ask` shape, `rate-limited` with `retryAfter`, role-based tool list, HTTP refusals for keys and organisations; C1 `GET /v1/service-accounts`. Log the change in its change list.

### Step 14: Full unit check
- [x] `npm run lint`, `npm run typecheck`, and the unit command all green; U1 and U14 MCP and route tests still green.

## Story traceability

| Story / AC | Steps |
|---|---|
| US2.11 AC2.11.1 | 6, 12 |
| US2.11 AC2.11.2 | 6 |
| US2.11 AC2.11.3 | 2, 5, 6, 12 |
| US4.1 AC4.1.1 | 6, 11 |
| US4.1 AC4.1.2 | 6 |
| US4.1 AC4.1.3 | 6, 7 |

## Testing Contract

```json
{
  "version": 1,
  "methodology": "tdd",
  "source": "team",
  "ordering": "For each testable layer, write a failing test first, then write the smallest code that makes it pass, then refactor with the tests green before moving on.",
  "scope": "mvp",
  "test_strategy": "standard",
  "project_type": "greenfield",
  "applicable_notes": [
    {
      "layer": "org",
      "text": "We treat tests as a first-class deliverable in every Bolt. The specific\nmethodology (TDD, BDD, ATDD, or classic test-after) is affirmed at\npractices-discovery and recorded in `team.md` under this heading with explicit\n`Methodology` and `Ordering` fields; Code Generation resolves those fields\nindependently from coverage, tooling, and scope notes.\n\nWhen no posture has been affirmed, our default per scope is:\n- **Methodology**: test-after\n- **Ordering**: implement each applicable testable layer, then write and run\n  that layer's tests.\n- `mvp`, `enterprise`, `feature`, `infra` add an 80% line-coverage\n  floor and CI execution before merge.\n- `bugfix`, `security-patch` add a targeted regression for the specific\n  bug/vulnerability and require the existing suite to remain green.\n- `express` uses the Minimal strategy: requirement-driven unit tests (one per\n  requirement, with a happy-path floor per component); existing tests remain\n  green.\n- `poc`, `refactor`, `workshop`, `classic` add no extra new-test floor and require the\n  existing suite to remain green.\n\nThe active `Test Strategy` still applies in every scope and determines test\nvolume/types. Scope floors are additive; they never reduce or replace the\nselected strategy.\n\nBuild and Test verifies defined coverage floors and affirmed quality targets;\nthey may not be weakened to make a step pass.\n\nAffirm a stricter posture in `team.md` if the team commits to one."
    },
    {
      "layer": "team",
      "text": "We write tests first. For every piece of work, the failing test comes before\nthe code that makes it pass.\n\n- **Methodology**: tdd\n- **Methodology evidence**: The team chose \"tests first (TDD): write the test,\n  then the code that passes it\" in the practices interview (Q3) and confirmed\n  it in the summary.\n- **Ordering**: For each testable layer, write a failing test first, then write\n  the smallest code that makes it pass, then refactor with the tests green\n  before moving on.\n- **Coverage floor**: at least 80% line coverage.\n- **CI**: the tests run in CI on every change; a failing test blocks the merge.\n- **Languages**: the rules apply equally to TypeScript and Rust code.\n- **Not allowed**: tests that pass whatever the code does.\n- **Tooling (suggestion only, not yet chosen)**: Vitest for TypeScript and\n  `cargo test` for Rust; the final choice is made with the tech stack."
    }
  ],
  "obligations": {
    "strategy": "standard",
    "strategy_volume": [
      "Five to eight tests per component.",
      "Unit tests plus integration tests for key boundaries.",
      "Add E2E, performance, or security tests when requirements demand them."
    ],
    "scope_floor": [
      "Meet an 80% line-coverage floor.",
      "Run the selected tests in CI before merge."
    ],
    "combination_rule": "Apply every selected-strategy obligation and every scope-floor obligation; neither replaces the other, and a targeted scope regression may add the narrowest necessary test type beyond the strategy default."
  },
  "plan_profile": {
    "methodology": "tdd",
    "runner_step": "Bootstrap the minimal test runner/configuration and record the exact unit-scoped command.",
    "runner_ready_before_first_test": true,
    "testable_layers": [
      "Data model / database behavior",
      "Repository / data access",
      "Business logic",
      "API / endpoint",
      "Frontend behavior"
    ],
    "steps": [
      "Project structure and production configuration skeleton.",
      "Bootstrap the minimal test runner/configuration and record the exact unit-scoped command.",
      "Data model / database behavior - Red: write the failing tests and record the failing command output.",
      "Data model / database behavior - Green: implement only enough behavior to pass.",
      "Data model / database behavior - Refactor: improve the implementation while tests stay green.",
      "Repository / data access - Red: write the failing tests and record the failing command output.",
      "Repository / data access - Green: implement only enough behavior to pass.",
      "Repository / data access - Refactor: improve the implementation while tests stay green.",
      "Business logic - Red: write the failing tests and record the failing command output.",
      "Business logic - Green: implement only enough behavior to pass.",
      "Business logic - Refactor: improve the implementation while tests stay green.",
      "API / endpoint - Red: write the failing tests and record the failing command output.",
      "API / endpoint - Green: implement only enough behavior to pass.",
      "API / endpoint - Refactor: improve the implementation while tests stay green.",
      "Frontend behavior - Red: write the failing tests and record the failing command output.",
      "Frontend behavior - Green: implement only enough behavior to pass.",
      "Frontend behavior - Refactor: improve the implementation while tests stay green.",
      "Environment/build configuration.",
      "Documentation and traceability."
    ]
  },
  "input_sha256": "sha256:4232200055261e476dfc540400b6618e7b87dc3265c0b469380d0545ccd3cfdb",
  "contract_sha256": "sha256:fb0bd51ccf810376990d1c04c1e9d9aaadfab99ac6a76ee650436c1e4ba5d355"
}
```
