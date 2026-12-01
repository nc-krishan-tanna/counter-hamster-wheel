# Scalability Requirements — U3 knowledge graph

Requirement NFR4 (`inception/requirements-analysis/requirements.md`): 100 people per organisation on one host, a second `api` copy without code changes. U3 keeps all state in PostgreSQL (`../functional-design/entities.md`).

| ID | Requirement | Pass/fail check |
|---|---|---|
| NFR4.1 | Each organisation supports 10,000 items, 50,000 versions, 30,000 links and contexts nested 10 deep while meeting `performance-requirements.md` | Load test seeded at this size |
| NFR4.2 | U3 holds no per-request state in `api` memory; two `api` copies give the same results | Test through two copies |
| NFR4.3 | Every U3 table is keyed and indexed by organisation first, so adding organisations does not slow one organisation's queries | Query plans in the load test use the organisation-first indexes |

## Sources
- `inception/requirements-analysis/requirements.md` (NFR4).
- `nfr-requirements-questions.md` summary.
