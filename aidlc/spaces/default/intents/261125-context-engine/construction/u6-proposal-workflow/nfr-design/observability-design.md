# Observability Design — U6 proposal workflow

How `../nfr-requirements/observability-requirements.md` is met. Metrics use the existing `api` registry; no organisation, user, proposal or content labels (NFR6.1).

| ID | Design |
|---|---|
| NFR13.1 | `ce_proposal_raised_total{origin}` and `ce_proposal_decided_total{outcome}` counters; `ce_proposal_open` gauge read by a count query on scrape, as U3's gauges are |
| NFR13.2 | The existing HTTP request histogram (`method`, `route`, `status`) already measures raise, decide and inbox latency by route template; no second histogram is added, and the requirement is met by that one |
| NFR13.3 | The existing `proposal_decision_seconds{outcome}` histogram (raised to decided) is the wait measure; U6 records into it for approve, reject and withdrawal, so no `ce_proposal_wait_seconds` is added |
| NFR13.4 | `ce_assessment_pending` gauge (proposals with no stored assessment for their current revision) and `ce_proposal_reassess_total{result}` (stored, unavailable, retried, dropped) |
| NFR13.5 | `ce_reroute_total` and `ce_reassess_request_total` counters |
| NFR13.6 | The existing health check already tests the database; U6 adds no endpoint |

Logs: one structured line per action with proposal id, action, outcome and duration; request id correlation is the existing one. Alert thresholds and dashboards are for the operation phase; the gauge `ce_assessment_pending` staying above 0 for an hour is the signal that the AI model is down.

## Sources
- `../nfr-requirements/observability-requirements.md` (NFR13.1 to NFR13.6).
- `../functional-design/rules.md` (BR4.2, BR6.1, BR8.3, BR9.1).
