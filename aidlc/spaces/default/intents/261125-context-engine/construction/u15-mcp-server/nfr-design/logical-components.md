# Logical Components — u15-mcp-server

Upstream: `functional-design/functional-spec.md`, `nfr-requirements/tech-stack-decisions.md`, `nfr-requirements/security-requirements.md`.

| Component | Where | Change |
|---|---|---|
| Principal purpose | `api/src/identity/services.ts` (`loadPrincipal`), `api/src/access/principal.ts` | `purpose` on service-account principals; no migration |
| Tool deadline | `api/src/db/with-organisation.ts` | `statementTimeoutMs` async storage and `SET LOCAL statement_timeout` |
| `/mcp` gate | `api/src/app.ts` | purpose check, refusal counter and log |
| MCP server | `api/src/mcp/server.ts` | `ask` tool; `propose_change` only for Contributors; `mcpRead` limit; 10 s deadline; outcome label; per-call log; `retryAfter` |
| Shared answer limit | `api/src/query/limit.ts` (new), `api/src/query/routes.ts` | `limitAnswer` moved out and reused |
| Limits | `api/src/access/rate-limits.ts` | `mcpRead` |
| Metrics and alert | `api/src/metrics.ts`, `api/src/alerts.ts` | outcome label, `mcp_refused_total`, `mcp_errors` rule |
| Agent list | `api/src/identity/services.ts`, `api/src/routes/u2.ts`, `api/openapi/v1.yaml` | `GET /v1/service-accounts` |
| Settings screen | `web/src/screens/settings/` | "AI agents" section: list, create with key shown once, revoke |
| Contract text | `inception/contract-design/contract-summary.md` | C2 `ask` shape, `rate-limited`, HTTP refusals; C1 list route |
| Load path list | `test/load/u3-paths.txt`, `test/load/u3.load.ts` | MCP scenario |
| Isolation tests | `api/test/isolation/isolation.u15.test.ts` | `ask` tool and the agent list route |

```mermaid
flowchart LR
  Agent -->|Bearer key| Pipeline[Access pipeline]
  Pipeline -->|Principal with purpose| Gate["/mcp gate"]
  Gate -->|agent only| Server[MCP server per request]
  Server --> Reads[search / get_item / get_item_links]
  Server --> Ask[ask -> U14 answer]
  Server -->|Contributor only| Propose[propose_change -> U6]
  Admin --> Settings[Settings: AI agents] --> Routes["/v1/service-accounts"]
```

Text fallback: an agent's key goes through the access pipeline, which adds the account's purpose; the `/mcp` gate lets only agents in; the per-request server offers reads and `ask` to all agents and `propose_change` to Contributors; Admins manage agents from Settings through the service-account routes.

## Summary

- No new service and no migration; changes sit in `api` and one Settings section.
