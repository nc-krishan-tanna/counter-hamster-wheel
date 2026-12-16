# Infrastructure Specification — u15-mcp-server

Upstream: `nfr-design/logical-components.md`, `nfr-design/security-design.md`, `nfr-design/performance-design.md`, `nfr-design/scalability-design.md`, `nfr-design/reliability-design.md`, `inception/domain-design/components.md`, `functional-design/functional-spec.md`, `inception/contract-design/contract-summary.md` (C2).

## What changes

| Area | Change |
|---|---|
| Services and containers | None. `/mcp` is served by the existing `api` container behind Caddy (`/mcp` is already routed to `api`). |
| Database | No migration and no new table. `mcp_read` rows land in the existing `rate_limit_counters` table (pruned by the existing `deleteOldCounters` run from the scheduler). |
| Environment variables | None. Agent keys are made by Admins at run time; only their hashes are stored (U2). |
| Network | Unchanged: agents reach `https://<organisation address>/mcp` over TLS through Caddy. |
| Resources | `api` memory and CPU limits unchanged: the everyday MCP load (20 agents × 30 calls a minute) is checked by the U3 read-load job (PD5). |
| Data location | No new stored data (NFR15). |

## Connecting an agent (shown in Settings → AI agents after creating a key, and added to `deploy/README.md` by this unit's code generation)

- Address: `https://<organisation address>/mcp`, transport Streamable HTTP, header `Authorization: Bearer <key>`.
- Example for Claude Code: `claude mcp add --transport http context-engine https://<organisation address>/mcp --header "Authorization: Bearer <key>"`.

## Rollback

Redeploy the previous `api` image tag (team practice). No data change to undo: removing U15 leaves agent accounts and proposals as they were; Reader agents simply see `propose_change` again (and are still refused by U6's role check).

## Summary

- No new service, container, migration or setting; U15 runs inside the existing API.
- Rollback is the previous image tag.
