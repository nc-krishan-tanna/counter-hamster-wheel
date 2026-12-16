# Unit Test Instructions — u15-mcp-server

## Framework

Vitest (already configured in the workspace), Testcontainers Postgres for integration tests (Docker needed), Testing Library and axe for web tests. Nothing new to install.

## Run this unit's tests

```bash
export PATH="$HOME/.docker/bin:$PATH" && npx vitest run --coverage.enabled=false u15.test
```

This runs only files named `*.u15.test.ts` / `*.u15.test.tsx`: `api/test/identity/principal.u15.test.ts`, `api/test/db/statement-timeout.u15.test.ts`, `api/test/query/limit.u15.test.ts`, `api/test/mcp/gate.u15.test.ts`, `api/test/mcp/tools.u15.test.ts`, `api/test/isolation/isolation.u15.test.ts`, `api/test/routes/service-accounts.u15.test.ts`, `api/test/alerts.u15.test.ts`, `web/test/screens/settings/agents.u15.test.tsx`.

Existing tests this unit changes and must keep green (run separately):

```bash
export PATH="$HOME/.docker/bin:$PATH" && npx vitest run --coverage.enabled=false api/test/mcp/mcp.u1.test.ts u14.test
```

End-to-end (needs the running stack; runs in CI): `npx vitest run --coverage.enabled=false e2e/w-mcp-server.u15.test.ts`.

## Coverage

The 80% line-coverage floor is set for the whole project; Build and Test checks it on the full suite. This unit's command turns coverage off, so it never fails on that threshold.

## Mocking and stubbing

- AI gateway: the existing fake gateway (answered, failing) used by U14 tests; no real model.
- Time and deadlines: lower the statement timeout via `statementTimeoutMs.run(200, …)` in tests; use `pg_sleep` for slow statements.
- Rate limits: insert counter rows or call `hitLimit` up to the cap rather than looping hundreds of MCP calls.
- MCP calls: the existing MCP client helper from `api/test/mcp/mcp.u1.test.ts` over `app.inject`.

## Test data

Each integration file creates its own organisations (A and B), users of each role, one agent account per role and an extraction account through existing seed helpers; no shared state between files; no real organisation content.
