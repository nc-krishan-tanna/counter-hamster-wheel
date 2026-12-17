# Observability Requirements — u16-chat-assistant

Upstream: `functional-design/rules.md` (BR1.3, BR2.7, BR5.3, BR6.4), `inception/requirements-analysis/requirements.md` (NFR13, NFR6).

| ID | Requirement | Target | How verified |
|---|---|---|---|
| NFR13.0 | Chat numbers reach the alert checker | The `chatbot` exposes its metrics on `/metrics` (internal network) and also reports them to the `api` every 15 s with `POST /internal/chat/observations` (counters and histogram buckets since the last report, chatbot token), which adds them to the `api`'s registry, the same way the worker's storage errors reach `api/src/alerts.ts`. When the `chatbot` is down no reports arrive and the uptime probe on its `/health` raises the outage instead | integration test: a report moves the `api`'s `chat_*` metrics |
| NFR13.1 | Speed of each step | Histograms `chat_ack_seconds`, `chat_step1_seconds`, `chat_step2_seconds`, labelled by `platform` | metrics test |
| NFR13.2 | Outcomes are counted | `chat_questions_total{platform, outcome}` with outcome in a fixed set: `answered`, `no-match`, `unmatched-user`, `suspended`, `unavailable` (AI down), `error` ("can't answer right now"), `too-long`, `empty`; `chat_events_dropped_total{reason}` with `duplicate`, `abandoned`; `chat_key_lookups_total{result}` with `found`, `not-found`, `error`; `chat_events_refused_total{platform, reason}` with reason in `signature`, `unlinked`, `rate-limited`, `too-large`; `chat_deliveries_total{result}` with `sent`, `already-sent`, `gone`, `failed`. Metric labels never carry organisation, workspace or user ids; those go only in log lines (NFR13.4) | metrics test |
| NFR13.3 | Alerts | In `api/src/alerts.ts`, from the reported numbers (NFR13.0): P2 `chat_step1_slow` when step 1 p95 is over 5 s for 15 minutes; P2 `chat_delivery_failing` when more than 10% of deliveries fail over 15 minutes; P2 `chat_errors` when more than 10% of questions end `error` over 15 minutes; P3 `chat_lookup_refusals` when over 100 key lookups end `not-found` in 15 minutes; P2 `chat_reports_missing` when no report has arrived for 2 minutes after one was received | alert tests |
| NFR13.4 | One log line per question and per delivery | `chat_question` and `chat_delivery` lines: organisation id, platform, workspace id, a hash of the user id, outcome, timings; no content (NFR6.1) | log test |
| NFR13.5 | Health | `chatbot` `/health` joins the uptime probe and Compose health checks | CI |

## Summary

- Each step is timed, each outcome counted from a fixed list, two alerts, and no content in logs.
