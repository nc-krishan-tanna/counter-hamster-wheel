# Monitoring Design — U3 knowledge graph

How U3's observability design (`../nfr-design/observability-design.md`) runs on the existing monitoring: prom-client on `api`'s `/metrics`, U2's `/alerts` sampler read by the uptime workflow, and Docker's log rotation. No new monitoring service.

## Metrics & KPIs

| Metric | Source | Threshold | Why it matters |
|---|---|---|---|
| `ce_kg_search_seconds` | `api` | p95 above 800 ms for 15 min | Warns before the 1 s target (NFR2.1) |
| `ce_kg_apply_seconds` | `api` | p95 above 400 ms for 15 min | Warns before 500 ms (NFR2.4) |
| `ce_kg_graph_page_seconds` | `api` | p95 above 1.6 s for 15 min | Warns before the 2 s first-page target (NFR3.1) |
| `ce_kg_out_of_date_total` | `api` | trend only | Concurrent edits are happening |
| `ce_kg_unowned_items`, `ce_kg_stale_items` | `api`, daily | trend only | Accountability health per organisation |

## Alerts

| Alert | Condition | Severity | Routes to |
|---|---|---|---|
| Search slow | as above | P2 | Tech leads' channel (failed uptime run); runbook: check the GIN index and query plans |
| Apply slow | as above | P2 | Tech leads' channel; runbook: check lock waits on items |
| Map slow | as above | P2 | Tech leads' channel; runbook: check the page query plan |
| Load test failed on a pull request | a target missed in the CI load test (Q1) | blocks merge | The pull request |

## SLIs / SLOs

| SLI | SLO target | Measurement window |
|---|---|---|
| Search p95 | at most 1 s | 30 days rolling |
| Map first page p95 | at most 2 s | 30 days rolling |
| Apply-change p95 | at most 500 ms | 30 days rolling |

## Logs & Tracing

Ids and codes only (NFR6.1). Tracing stays deferred, as in U1 and U2.

## Sources
- `../nfr-design/observability-design.md`, `../nfr-design/performance-design.md`.
- `../../u2-identity-admin/infrastructure-design/monitoring-design.md` (the `/alerts` mechanism).
