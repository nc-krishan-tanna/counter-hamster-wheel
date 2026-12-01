# Performance Requirements — U3 knowledge graph

Measured at the size in `scalability-requirements.md` (10,000 items per organisation) on the reference host of requirement NFR4 (`inception/requirements-analysis/requirements.md`). Answers: `nfr-requirements-questions.md` summary. Operations are those in `../functional-design/functional-spec.md`.

| ID | Requirement | Pass/fail check |
|---|---|---|
| NFR2.1 | Search returns within 1 s at p95, leaving the 5 s answer budget (NFR2) for the AI model | Load test: p95 of `KnowledgeGraphReader.search` at or below 1 s |
| NFR2.2 | An item read (current version, links, owners, freshness, sources) returns within 300 ms at p95 | Load test on `GET /v1/items/{id}` |
| NFR2.3 | Neighbours at depth 2 return within 100 ms at p95; who-may-approve within 50 ms at p95 | Load test on the C7 operations |
| NFR2.4 | Applying an approved change returns within 500 ms at p95 | Load test on `applyApprovedChange` |
| NFR3.1 | The whole graph for the map, or the graph at a past time, returns within 2 s at p95 (NFR3 list-view target) | Load test on `GET /v1/graph` with and without a time |

## Sources
- `inception/requirements-analysis/requirements.md` (NFR2, NFR3, NFR4).
- `../functional-design/functional-spec.md` (C7 operations, W1 to W7).
