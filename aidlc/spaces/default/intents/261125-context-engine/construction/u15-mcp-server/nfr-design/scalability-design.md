# Scalability Design — u15-mcp-server

Upstream: `nfr-requirements/scalability-requirements.md` (NFR4.2 to NFR4.4).

## SC1 Stateless (NFR4.2)

No change: `handleMcpRequest` builds a fresh server and transport per request with `sessionIdGenerator: undefined` and `enableJsonResponse: true`. No in-memory cache of keys or tool lists.

## SC2 Shared counters (NFR4.3)

`mcpRead` and `askAnswer` use the existing `rate_limits` table through `hitLimit`; every `api` copy sees the same counts. Fixed 60-second windows; a burst of up to 600 across a boundary is accepted (NFR4.1 sized for it).

## SC3 Bounded list (NFR4.4)

`GET /v1/service-accounts` returns at most 200 rows, no paging.

## Summary

- Nothing is kept in memory, and limits are counted in the database, so more copies of the API just work.
