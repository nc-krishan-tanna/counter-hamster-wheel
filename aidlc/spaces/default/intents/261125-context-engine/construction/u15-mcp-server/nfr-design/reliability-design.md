# Reliability Design — u15-mcp-server

Upstream: `nfr-requirements/reliability-requirements.md` (NFR10.1 to NFR10.5).

## RD1 AI model down (NFR10.1)

Read and propose tools never call the AI gateway. `ask` relays U14's `unavailable` status (with search results) as a normal result, not `isError`.

## RD2 Idempotent proposals (NFR10.2)

Unchanged: `propose_change` passes `idempotencyKey` to U6's `propose`.

## RD3 Error mapping (NFR10.3)

The `tool()` wrapper: `ProblemError` → `isError` with `{ code, title, errors, retryAfter? }`; a Postgres `57014` (statement timeout) → `isError` `dependency-unavailable`; anything else → `isError` `internal`, logged as `{ event: 'mcp_tool', tool, outcome: 'internal', error: <class name> }` with no message text that could hold item content. The existing `ctx.logError(error)` call in the wrapper (which logs the full error) is removed in favour of that line.

## RD4 Revoke at once (NFR10.4)

Unchanged: the key lookup reads `status` on every request; no cache.

## RD5 Database down (NFR10.5)

Unchanged: the pipeline's key lookup fails and the global error handler answers 503 `unavailable`. A test closes the pool and calls `/mcp`.

## Summary

- Agents can search, read and propose with the AI model down; errors are mapped to clear codes; a revoked key stops at once.
