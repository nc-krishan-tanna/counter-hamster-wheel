# Performance Requirements — U6 proposal workflow

Measured at the size in `scalability-requirements.md` on the reference host of requirement NFR4 (`inception/requirements-analysis/requirements.md`). Operations are those in `../functional-design/functional-spec.md`. No question was needed: the targets below follow the targets U3 already set (`construction/u3-knowledge-graph/nfr-requirements/performance-requirements.md`) and are stated as assumptions in `tech-stack-decisions.md`.

| ID | Requirement | Pass/fail check |
|---|---|---|
| NFR1.1 | A raised proposal is stored and visible to its approvers within 1 s at p95 of the request, so the 5-minute target for source changes (NFR1) is spent on the connector, not here. The impact assessment does not delay the response: it is stored when it finishes, and the proposal shows "assessing" until then (BR4.1, BR4.2) | Load test on `POST /v1/proposals`: p95 at or below 1 s with the stub AI model set to take 30 s |
| NFR1.2 | A decision (approve, request changes, reject), including applying the change through U3 when the last party approves, returns within 1 s at p95 | Load test on `POST /v1/proposals/{id}/decisions` using the 500 ms p95 apply of U3 as part of the budget |
| NFR1.3 | The Reviews inbox (`GET /v1/proposals`, "mine" and other filters) returns the first page of 50 within 300 ms at p95 | Load test with 2,000 open proposals in the organisation |
| NFR1.4 | One proposal with its parties, approvals, weight and stored assessment (`GET /v1/proposals/{id}`) returns within 300 ms at p95 | Load test on the route |
| NFR1.5 | Working out the parties of one proposal (BR2.2) takes at most 100 ms at p95 and at most one U3 approvers-for call per affected item | Unit and load test; call count asserted |
| NFR1.6 | The reroute after a person leaves (BR6.1) handles 200 waiting proposals within one transaction in 10 s | Test with 200 seeded proposals |

## Sources
- `inception/requirements-analysis/requirements.md` (NFR1, NFR2, NFR4).
- `../functional-design/functional-spec.md` (W1 to W6) and `rules.md` (BR2.2, BR4.1, BR4.2, BR6.1).
