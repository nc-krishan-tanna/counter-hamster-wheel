# Performance Design — U3 knowledge graph

How U3 meets `../nfr-requirements/performance-requirements.md` at 10,000 items per organisation. Answer: `nfr-design-questions.md` Q1 (map paged and streamed).

| Requirement | Design |
|---|---|
| NFR2.1 Search 1 s | `item_search (organisation_id, item_id, document tsvector)` holds one row per unarchived item's current version: title weight A, why weight B, content and text type fields weight C, English configuration. GIN index on `document`; query with `websearch_to_tsquery`, rank with `ts_rank_cd`, 50 per page. The row is rewritten in the same transaction that applies a change, and deleted on archive |
| NFR2.2 Item read 300 ms | Primary-key reads of the item and its current version; links by the two link indexes below; owners and freshness computed in the same round trip |
| NFR2.3 Neighbours 100 ms, approvers 50 ms | Partial indexes `links (organisation_id, from_item_id) WHERE removed_in_version_id IS NULL` and the same on `to_item_id`. Depth 1 is one query, depth 2 a second query over the first's ids. The context walk is one recursive query over the "in context" index, stopping at 50 steps |
| NFR2.4 Apply 500 ms | One transaction: lock the item row, insert the version, update the current pointer, insert or close links, rewrite the search row. No full-graph work |
| NFR3.1 Map (Q1) | `GET /v1/graph?cursor&limit=2000&asOf` returns pages of up to 2,000 items with the links between returned items and earlier pages, ordered by (approved_at, item_id). The first page fixes `asOf` (the request time) in its cursor, so every later page reads the graph as at that moment. Targets: first page within 2 s at p95; the whole map at 10,000 items within 5 s. Each page carries only what the map draws (id, title, type, status, owner ids, context id, link ids and types) |
| BR8.4 Point in time | `item_versions.approved_at` and `links.added_at, removed_at` are indexed with the organisation; "as at T" picks each item's latest version with `approved_at <= T` and links live at T |

## Sources
- `../nfr-requirements/performance-requirements.md`, `../functional-design/functional-spec.md`.
- `nfr-design-questions.md` Q1 and summary.
