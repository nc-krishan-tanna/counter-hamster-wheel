# Observability Design — U14 knowledge query

Designs for `../nfr-requirements/observability-requirements.md` (NFR13.1 to NFR13.5). Metrics go on `api`'s existing `/metrics` endpoint (contract C8) through the same registry the other units use. No label carries user text.

## Metrics

| Metric | Type | Labels | Recorded where |
|---|---|---|---|
| `ce_query_requests_total` | counter | `route` (search, answer, conversation, life-summary), `outcome` (answered, no-match, unavailable, rate-limited, error) | Once per request, in the route handler's finally block |
| `ce_query_duration_seconds` | histogram, buckets 0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 20, 30 | `route` | Same place |
| `ce_query_stage_seconds` | histogram, same buckets | `stage` (search-terms, search, answer-model, summary-model) | Around each step |
| `ce_query_citations_dropped_total` | counter | none | Citation check |
| `ce_conversation_expired_total` | counter | none | Expiry job, per batch |

U4's existing `ce_ai_calls_total` already counts model calls by task and outcome, including the new `busy` outcome for a full answer pool.

## Logs

One structured line per request from the existing request logger: route, status, duration, request id, organisation id. U14 adds a line per expiry job run: organisation id, conversations deleted, drafts discarded. Never a question, answer or item text.

## Alerts

Defined in Observability Setup from the SLO table in the requirements:

| Alert | Rule |
|---|---|
| Slow search | p95 of `ce_query_duration_seconds{route="search"}` above 0.8 s for 15 minutes |
| Slow answers | p95 of `ce_query_duration_seconds{route="answer"}` above 8 s for 15 minutes |
| Model trouble | `unavailable` share of `ce_query_requests_total{route="answer"}` above 3% for 15 minutes |
| Possible injection | any increase of `ce_query_citations_dropped_total` over a day (warning, not paging) |

## Tracing

None added: the request id is already on every log line; a trace system is not part of the stack (NFR12).

## Sources
- `../nfr-requirements/observability-requirements.md`, `inception/contract-design/contract-summary.md` (C8).
