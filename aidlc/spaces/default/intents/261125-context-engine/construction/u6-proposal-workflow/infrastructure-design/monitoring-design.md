# Monitoring Design — U6 proposal workflow

Implements `../nfr-design/observability-design.md` on the existing metrics endpoint. U6 adds no scrape, dashboard or alert rule file; the table below is what the operation phase wires up.

## Metrics & KPIs

| Metric | Source | Threshold | Why it matters |
|---|---|---|---|
| `ce_proposal_raised_total{origin}`, `ce_proposal_decided_total{outcome}` | `api` | none (counters) | Volume and outcome mix |
| `ce_proposal_open` | `api` gauge | none | Backlog of waiting proposals |
| `proposal_decision_seconds{outcome}` (existing) | `api` | none | Time from raised to decided (BR9.1 shows it per proposal) |
| HTTP request histogram by route (existing) | `api` | p95 over budgets in `../nfr-requirements/performance-requirements.md` | Proposal latency of NFR13 |
| `ce_assessment_pending` | `api` gauge | above 0 for 1 hour | The AI model is down or the job is stuck |
| `ce_proposal_reassess_total{result}` | `api` | `unavailable` rising | Failed assessments |
| `ce_reroute_total`, `ce_reassess_request_total` | `api` | none | Leaving-owner and support activity |

## Alerts

| Alert | Condition | Severity | Routes to |
|---|---|---|---|
| Assessments stuck | `ce_assessment_pending` above 0 for 1 hour | warning | the operator named in the operation phase |
| Proposal path errors | 5xx rate on `/v1/proposals*` above 1% for 10 minutes | warning | same |
| Reassess dead letters | any job in `proposal.reassess.dead` | warning | same |

## SLIs / SLOs

| SLI | SLO target | Measurement window |
|---|---|---|
| Raise a proposal under 1 s | 95% | 30-day rolling |
| Decision under 1 s | 95% | 30-day rolling |
| Proposal routes without a 5xx | 99.5% | 30-day rolling |

## Logs & Tracing

One structured line per action with proposal id, action, outcome and duration; request id correlation is the existing one; no content, reasons or comments are logged (NFR6.1). No dashboard is added in U6; the proposal panels belong with the operation phase.

## Sources
- `../nfr-design/observability-design.md`, `../nfr-requirements/observability-requirements.md`.
