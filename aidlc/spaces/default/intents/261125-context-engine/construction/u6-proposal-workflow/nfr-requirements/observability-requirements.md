# Observability Requirements — U6 proposal workflow

Metrics go on `api`'s existing metrics endpoint with the `ce_` prefix and carry no organisation or content labels (NFR6.1). Proposal latency is a named measure in NFR13.

| ID | Requirement | Pass/fail check |
|---|---|---|
| NFR13.1 | `ce_proposal_raised_total{origin}`, `ce_proposal_decided_total{outcome}` and `ce_proposal_open` (a gauge of open proposals) exist | Test reads the metrics endpoint after each action |
| NFR13.2 | `ce_proposal_latency_seconds{operation}` is a histogram for raise, decide and inbox reads; it is the proposal latency of NFR13 | Test: histogram has samples after a request |
| NFR13.3 | `ce_proposal_wait_seconds` records the time from raised to decided, so slow approvals are visible (BR9.1 shows wait on screen; this is the aggregate) | Test after a decision |
| NFR13.4 | `ce_assessment_pending` (gauge) and `ce_proposal_reassess_total{result}` show assessments waiting or failing after the model is down (BR4.2) | Test with the stub provider down |
| NFR13.5 | `ce_reroute_total` and `ce_reassess_request_total` count reroutes after a person leaves and re-assess requests raised (BR6.1, BR8.3) | Test after each |
| NFR13.6 | The existing health check reports U6 as healthy when its tables answer; no new health endpoint | Existing health test still passes |

Alerting thresholds, dashboards and the response to them belong to the operation phase.

## Sources
- `inception/requirements-analysis/requirements.md` (NFR13, NFR6).
- `../functional-design/rules.md` (BR4.2, BR6.1, BR8.3, BR9.1).
