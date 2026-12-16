# Tech Stack Decisions — u15-mcp-server

Upstream: `functional-design/functional-spec.md`, `inception/requirements-analysis/requirements.md` (NFR5, NFR11, NFR12).

No new dependency. U15 reuses what is already installed:

| Need | Choice | Why |
|---|---|---|
| MCP protocol | `@modelcontextprotocol/sdk` (`McpServer`, `WebStandardStreamableHTTPServerTransport`), already used by U1 | Official SDK; per-request registration gives per-role tool lists for free |
| Input checks | `zod`, already used by the MCP tools | Same as the other tools |
| Rate limits | Existing database limiter (`hitLimit`, `LIMITS`) | Holds across `api` copies |
| Answers | U14's `KnowledgeQuery` | One answer path for people and agents |
| Metrics | `prom-client` via `api/src/metrics.ts` | Existing registry |
| Web screen | Existing React app and Settings tabs (U19) | Same components and accessibility checks |
| Tests | Vitest, testcontainers Postgres, existing MCP client test helper | Team practice (TDD, 80% coverage) |

Language: TypeScript only; no Rust in this unit.

## Summary

- Nothing new to install; U15 builds on the MCP library, limiter and answer service already in place.
