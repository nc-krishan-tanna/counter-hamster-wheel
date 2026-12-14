# Monitoring Design — U14 knowledge query

Implements `../nfr-design/observability-design.md` on `api`'s existing metrics endpoint. U14 adds no scrape, dashboard or alert rule file; the tables below are what the operation phase wires up.

## Metrics & KPIs

| Metric | Source | Threshold | Why it matters |
|---|---|---|---|
| `ce_query_requests_total{route, outcome}` | `api` | `unavailable` share above 3% | Answer quality and model health |
| `ce_query_duration_seconds{route}` | `api` | p95 search above 0.8 s; p95 answer above 8 s | NFR2.1 and NFR2.3 |
| `ce_query_stage_seconds{stage}` | `api` | none | Tells slow models from slow search |
| `ce_query_citations_dropped_total` | `api` | any increase in a day | Model misbehaviour or prompt injection |
| `ce_conversation_expired_total` | `api` | none | Retention is running |
| `ce_ai_calls_total{task, outcome="busy"}` (existing, U4) | `api` | rising for `answer` | The answer pool is too small for the load |

## Alerts

| Alert | Condition | Severity | Routes to |
|---|---|---|---|
| Slow search | p95 search above 0.8 s for 15 minutes | warning | the operator named in the operation phase |
| Slow answers | p95 answer above 8 s for 15 minutes | warning | same |
| Model trouble | `unavailable` share of answers above 3% for 15 minutes | warning | same |
| Possible injection | `ce_query_citations_dropped_total` increased in the last day | info | same |
| Expiry stuck | any job in `conversation.expire.dead` | warning | same |

## SLIs / SLOs

| SLI | SLO target | Measurement window |
|---|---|---|
| Search under 1 s | 95% | 1-hour rolling |
| Model-written answer under 10 s | 95% | 1-hour rolling |
| Answers not `unavailable` | 95% | 1-hour rolling |

## Logs & Tracing

The existing request logger writes one line per request (route, status, duration, request id, organisation id). The expiry job logs one line per organisation run with counts only. No question, answer or item text is logged (NFR6.1). No tracing is added; the request id correlates lines. No dashboard is added in U14.

## Sources
- `../nfr-design/observability-design.md`, `../nfr-requirements/observability-requirements.md`.
