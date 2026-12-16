## Review

**Verdict:** READY
**Reviewer:** aidlc-architecture-reviewer-agent
**Date:** 2026-12-16
**Iteration:** 1
**Verdict Dictated:** no

### Findings

| ID | Severity | Location | Finding | Required action | Status |
|---|---|---|---|---|---|
| R-01 | Major | aidlc/spaces/default/intents/261125-context-engine/construction/u15-mcp-server/nfr-requirements/security-requirements.md > NFR5.11; api/test/mcp/gate.u15.test.ts > 'refuses a body over 1 MB with 413' | NFR5.11 says `/mcp` bodies are capped at 256 KB. The code keeps Fastify's 1 MB default (no `bodyLimit` on the `/mcp` route in `api/src/app.ts`) and the test asserts 1 MB. The requirement is therefore not met as written, and the test checks a different number from the approved requirement. The developer logged this as an open question rather than resolving it. | Decide and record it. My view: keep 1 MB. `propose_change` allows `content` up to 100,000 characters, which can be about 400 KB in UTF-8, so a 256 KB cap would reject proposals the tool schema accepts. Then amend NFR5.11 to 1 MB (loop back to NFR requirements) so the requirement, SD8 and the test agree. If 256 KB is wanted instead, set an explicit `bodyLimit` on the `/mcp` route, lower the `content` maximum to fit, and change the test to 256 KB. | New |
| R-02 | Minor | api/src/mcp/server.ts > `problemOf`; nfr-requirements/reliability-requirements.md > NFR10.5 | NFR10.5 (database down gives 503 `unavailable`, no hang) has no test. Inside a tool, only SQLSTATE 57014 maps to `dependency-unavailable`. A connection error (refused, terminated, pool exhausted) maps to `internal`, so a database outage mid-call is reported as an internal error and counts towards the `mcp_errors` P2 alert as a code fault. | Map connection-class failures (SQLSTATE 08xxx, 57P01, 53300, ECONNREFUSED/ETIMEDOUT) to `dependency-unavailable` in `problemOf`, and add the NFR10.5 test with the pool closed. If you defer the test, record it as an owned item for Build and Test. | New |
| R-03 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u15-mcp-server/code-generation/code-summary.md; nfr-requirements/performance-requirements.md > NFR2.3, NFR2.4 | No timing test exists for the per-request server build (under 10 ms p95) or for `tools/list` and `initialize` (200 ms p95). The server is rebuilt on every request, which is the cost NFR2.3 exists to bound. | Add the small timing test for NFR2.3 and a `tools/list` check for NFR2.4, or have Build and Test own them explicitly and record that in the plan's traceability. | New |
| R-04 | Minor | api/src/mcp/server.ts > `tool()` wrapper; api/src/db/with-organisation.ts > `statementTimeoutMs` | The 10 s deadline is a per-statement Postgres timeout, set only inside `withOrganisation` transactions. A tool that runs several statements can exceed 10 s in total. Work on the pool outside `withOrganisation`, such as the limit check, is not covered. Scope does not leak: the value comes from AsyncLocalStorage per call and `set_config(..., true)` is reset at the end of the transaction. Tests cover timeout, rollback, no limit outside the scope, and read-only transactions. Nested use opens its own transaction and re-applies the value. | Say in the design and code comment that the deadline is per statement. If a whole-call bound matters (NFR2.5), add an overall `Promise.race` timeout around `run(args)`. | New |
| R-05 | Minor | api/src/mcp/server.ts > `tool()` wrapper | Arguments that fail the zod input schema are rejected by the MCP library before the wrapper runs. Those calls get no `mcp_tool_duration_seconds` sample or `mcp_tool` log line, so `validation-failed` can never appear for schema errors, and a bad-argument flood is invisible. | Check by test that a schema-invalid call is observable. If not, count it (for example by wrapping `tools/call` handling) or document the gap. | New |
| R-06 | Minor | web/src/screens/settings/AgentsTab.tsx > line 70 (`claude mcp add` command) | The command shown to Admins was not checked against current Claude Code docs (the developer says the lookup failed). The key appears only in component state and the clipboard, with no storage or logging; that part is fine. | Verify the command syntax before release and keep the wording in one place so it can be corrected. | New |

### Validation Tool Results

| Tool | Result | Interpretation |
| --- | --- | --- |
| `npx vitest run --coverage.enabled=false u15.test mcp.u1` | PASS: 10 files, 50 tests | The unit's API and web tests pass, including gate, tools, limits, statement timeout, alerts, isolation and agents tab. The e2e needs the container stack and was not run here. It is wired into both CI e2e steps (standard and hosted) in `.github/workflows/ci.yml`. |
| Manual trace: /mcp gate | PASS | `loadPrincipal` sets `purpose` for service accounts. Bearer and system principals without `purpose='agent'` (the extraction account, the worker system principal) get `forbidden`, counted in `mcp_refused_total{reason}` with a bounded label. The log line carries no credential. |
| Manual trace: roles and limits | PASS | `propose_change` is registered only for Contributor, and `canPropose` re-checks it. The read limit is per agent (300 a minute) and `ask` shares the organisation's 60. Outcome and tool labels are drawn from closed sets. Log lines hold ids, outcome and duration only. |

### Summary

The implementation meets the design's security rules and the unit's acceptance criteria, and the 50 tests pass with meaningful assertions (they fail without the code). The main gap is that NFR5.11 (256 KB) disagrees with the shipped and tested 1 MB cap. I recommend keeping 1 MB and correcting the requirement. The minor items are untested NFR2.3, NFR2.4 and NFR10.5, with database connection errors mapped to `internal`, plus the per-statement scope of the deadline.
