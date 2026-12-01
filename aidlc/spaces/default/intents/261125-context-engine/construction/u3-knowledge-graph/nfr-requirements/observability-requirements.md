# Observability Requirements — U3 knowledge graph

Requirement NFR13 (`inception/requirements-analysis/requirements.md`). Metrics go on `api`'s existing `/metrics` (contract C8 in `inception/contract-design/contract-summary.md`), with organisation ids and codes as labels only.

| ID | Requirement | Pass/fail check |
|---|---|---|
| NFR13.1 | Histograms: apply-change time, search time, item-read time, graph time (`performance-requirements.md`) | Present on `/metrics` |
| NFR13.2 | Counters: out-of-date refusals, archived items, ownership changes from deactivation | Each case moves its counter |
| NFR13.3 | Gauges per organisation, refreshed by the daily check: unowned items, stale items | Test: values match a seeded organisation |
| NFR13.4 | Alerts below target: search p95 above 800 ms or apply p95 above 400 ms for 15 minutes, read through U2's `/alerts` | Test: `/alerts` reports firing |

## Sources
- `inception/requirements-analysis/requirements.md` (NFR13).
- `performance-requirements.md`.
