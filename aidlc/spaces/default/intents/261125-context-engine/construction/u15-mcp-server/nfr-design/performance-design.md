# Performance Design — u15-mcp-server

Upstream: `nfr-requirements/performance-requirements.md` (NFR2.1 to NFR2.5, NFR4.1), `functional-design/functional-spec.md`.

## PD1 Read tools stay model-free (NFR2.1)

`search_knowledge`, `get_item`, `get_item_links` keep calling U14's `query.search` and U3's reads; no AI call. One extra database round trip per call for the `mcpRead` limit (one upsert).

## PD2 `ask` reuses U14 (NFR2.2)

`ask` calls `knowledgeQuery.answer(principal, { question }, itemUrl)` (the same three arguments U14's route passes; `itemUrl` from the `/mcp` request), which already applies U14's 28 s deadline, its separate answer slots and its timing histograms. The `ask` result type reuses U14's answer type; the MCP `LabelledSearch` view is widened to accept it. No second deadline is layered on top.

## PD3 Deadline for the other tools (NFR2.5)

A real database deadline, not a timer race. `api/src/db/with-organisation.ts` gains an exported `AsyncLocalStorage<number>` (`statementTimeoutMs`); when it holds a value, `withOrganisation` runs `SELECT set_config('statement_timeout', <ms>, true)` right after the organisation setting, so it ends with the transaction. The MCP `tool()` wrapper runs every non-`ask` handler inside `statementTimeoutMs.run(10_000, ...)`. A slow statement is cancelled by Postgres (SQLSTATE `57014`), its transaction rolls back (so a timed-out `propose_change` never commits) and the connection returns to the pool; the wrapper maps `57014` to `isError` `dependency-unavailable` (a C1 code). The limit applies per statement, and the rate-limit upsert runs before it; that is enough here because each read tool runs one or two statements. Nothing changes for callers outside MCP.

## PD4 Per-request server (NFR2.3, NFR2.4)

`createMcpServer` already runs per request; registering four or five tools is a few object allocations. `initialize` and `tools/list` touch the database only through the pipeline's key lookup.

## PD5 Load check (NFR4.1)

`test/load/u3-paths.txt` gains `api/src/mcp/` so the U3 read-load job runs when this code changes; `test/load/u3.load.ts` (the API read load test, not U13's worker memory test) gains an MCP scenario: 20 agents × 30 `search_knowledge` calls a minute (everyday load, 10 a second; changed from 270 after the first CI run) for 2 minutes, asserting p95 under 1 s, no 5xx and no `rate-limited` results.

## Summary

- Reads stay quick because they use no AI; `ask` reuses U14's timing rules.
- Every other tool stops after 10 seconds instead of hanging.
