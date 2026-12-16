# Scalability Requirements — u15-mcp-server

Upstream: `functional-design/functional-spec.md`, `functional-design/rules.md` (BR1.1, BR2.2), `inception/requirements-analysis/requirements.md` (NFR4).

| ID | Requirement | Target |
|---|---|---|
| NFR4.2 | `/mcp` stays stateless | No session or per-agent state in `api` memory; the server is built per request; a second `api` copy serves any request (existing `sessionIdGenerator: undefined`, kept) |
| NFR4.3 | Limits live in the database | `mcpRead` and `askAnswer` use the existing database rate-limit table, so limits hold across `api` copies |
| NFR4.4 | Expected load | Up to 20 agent accounts per organisation of 100 people; 300 read calls a minute per agent at most; the list route returns at most 200 accounts |

## Summary

- Nothing is kept in memory between calls, so more `api` copies just work.
- Limits are counted in the database, shared by every copy.
