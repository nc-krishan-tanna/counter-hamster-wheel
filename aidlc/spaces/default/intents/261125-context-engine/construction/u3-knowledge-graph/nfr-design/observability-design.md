# Observability Design — U3 knowledge graph

How U3 meets `../nfr-requirements/observability-requirements.md`, on `api`'s prom-client registry and U2's `/alerts` (contract C8 in `inception/contract-design/contract-summary.md`). Labels hold organisation ids and codes only.

| Metric | Type | Labels | Requirement |
|---|---|---|---|
| `ce_kg_apply_seconds` | histogram | none | NFR13.1 |
| `ce_kg_search_seconds`, `ce_kg_item_read_seconds`, `ce_kg_graph_page_seconds` | histogram | none | NFR13.1 |
| `ce_kg_out_of_date_total` | counter | none | NFR13.2 |
| `ce_kg_archived_total`, `ce_kg_owner_removed_total` | counter | none | NFR13.2 |
| `ce_kg_unowned_items`, `ce_kg_stale_items` | gauge | `organisation_id` | NFR13.3, refreshed by the daily check |

| Alert | Condition | Severity |
|---|---|---|
| Search slow | `ce_kg_search_seconds` p95 above 800 ms for 15 min | P2 |
| Apply slow | `ce_kg_apply_seconds` p95 above 400 ms for 15 min | P2 |
| Map slow | `ce_kg_graph_page_seconds` p95 above 1.6 s for 15 min | P2 |

All three are evaluated by U2's `/alerts` sampler and read by the uptime workflow (U2 monitoring design).

## Sources
- `../nfr-requirements/observability-requirements.md`, `performance-design.md`.
