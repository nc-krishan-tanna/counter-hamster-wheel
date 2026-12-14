# Observability Requirements — U14 knowledge query

Requirement NFR13 (`inception/requirements-analysis/requirements.md`): each service has a health check and its error rate and latency are measurable. U14 uses `api`'s existing health routes and metrics endpoint (contract C8 in `inception/contract-design/contract-summary.md`); it adds metrics only. No label ever carries question, answer or item text (NFR6.1 in `security-requirements.md`).

| ID | Requirement | Pass/fail check |
|---|---|---|
| NFR13.1 | `ce_query_requests_total{route, outcome}` counts search, answers, conversation messages and life summaries by outcome (`answered`, `no-match`, `unavailable`, `rate-limited`, `error`) | Test: one call of each outcome moves its counter |
| NFR13.2 | `ce_query_duration_seconds{route}` histogram, buckets up to 30 s, so the NFR2.1, NFR2.3 and NFR2.6 targets can be read from it | Test: the histogram is exposed and observed per route |
| NFR13.3 | `ce_query_stage_seconds{stage}` for `search-terms`, `search`, `answer-model`, `summary-model`, so slow models are told apart from slow search | Test: each stage observed once per answer |
| NFR13.4 | `ce_query_citations_dropped_total` counts citations dropped by BR3.3, as a sign of model misbehaviour or prompt injection | Test: a stub answer citing an unsent item moves it |
| NFR13.5 | `ce_conversation_expired_total` and the job's run result through the existing job metrics (C3 queue depth and dead letters) | Test: the expiry job moves the counter |

## Alerts and SLOs (set in Observability Setup)

| SLO | Alert below breach |
|---|---|
| 95% of searches within 1 s over a rolling 1 hour | p95 above 0.8 s for 15 minutes |
| 95% of model-written answers within 10 s over a rolling 1 hour | p95 above 8 s for 15 minutes |
| `unavailable` answers below 5% over a rolling 1 hour | above 3% for 15 minutes (model trouble) |

## Sources
- `inception/requirements-analysis/requirements.md` (NFR2, NFR6, NFR13); `inception/contract-design/contract-summary.md` (C3, C8).
- `../functional-design/rules.md` (BR3.3).
