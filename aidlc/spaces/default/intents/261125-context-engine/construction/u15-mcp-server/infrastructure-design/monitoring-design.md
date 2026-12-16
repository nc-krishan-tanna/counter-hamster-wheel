# Monitoring Design — u15-mcp-server

Upstream: `nfr-design/observability-design.md` (OD1 to OD3), `nfr-design/reliability-design.md`.

| Signal | Source | Use |
|---|---|---|
| `mcp_tool_duration_seconds{tool, outcome}` | `api` `/metrics` | SLI: p95 read tools < 5 s, `ask` < 10 s; outcome mix |
| `mcp_refused_total{reason}` | `api` `/metrics` | A rise in `unauthenticated` shows key guessing or a stale agent config |
| `mcp_errors P2 firing` | `api/src/alerts.ts` | Over 10 minutes, ≥ 20 calls and > 5% `internal` outcomes; is read by the existing 15-minute `/mcp` and alerts probe in `.github/workflows/uptime.yml`, whose filter `^[a-z_]+ P[12] firing` fails the uptime job and GitHub notifies the team; the rule keeps firing while the 10-minute window holds, so a burst shorter than the probe interval can be missed (accepted: sustained errors are what matter) |
| `mcp_tool` and `mcp_refused` log lines | `api` stdout (JSON) | Per-call trail without words; search by `serviceAccountId` |

Health: the existing `api` health check covers `/mcp` (same process). No new dashboard; the two metrics join the existing API panel.

Runbook line for `mcp_errors`: check `api` logs for `event: 'mcp_tool', outcome: 'internal'` and the `error` class; if one agent causes it, an Admin revokes it in Settings → AI agents; if all agents, roll back the `api` image.

## Summary

- Two metrics, one P2 alert and per-call logs; covered by the existing API health check.
