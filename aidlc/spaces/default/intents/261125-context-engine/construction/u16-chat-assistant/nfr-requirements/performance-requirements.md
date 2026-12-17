# Performance Requirements — u16-chat-assistant

Upstream: `functional-design/functional-spec.md` (WF1, WF7), `functional-design/rules.md` (BR2.1, BR2.6, BR2.7, BR6.3), `inception/requirements-analysis/requirements.md` (NFR2, NFR4), `inception/contract-design/contract-summary.md` (C1, C6), U14's answer targets. Answers: `nfr-requirements-questions.md`.

| ID | Requirement | Target | How measured |
|---|---|---|---|
| NFR2.1 | First reply is quick (AC4.2.1) | Step 1 (closest approved item, or "nothing matches", or "can't match your account") is posted within 5 s of the event arriving for 95% of questions. Design budget 4.5 s with per-call caps (BR2.7). Expected on the reference host: keys from memory under 1 ms (cold lookup about 20 ms), identity check about 30 ms, search about 300 ms (U3's p95 target is 1 s), item text about 50 ms, posting about 300 ms (Slack or Teams), so about 0.7 s typical and 2.5 s at a slow p95 | `chat_step1_seconds{platform}` p95; integration test with stand-in platforms and a 5 s deadline |
| NFR2.2 | AI answer follows U14's target | Step 2 is posted within 10 s of the event at p95; hard stop at 25 s (BR2.6) | `chat_step2_seconds{platform}` p95 |
| NFR2.3 | Events are acknowledged in time | Verified Slack events and Teams activities are acknowledged within 1 s at p99 when the organisation's keys (and, for Teams, Microsoft's signing keys) are already in memory, and within 2 s at p99 including a cold key lookup (0.5 s cap) and a Microsoft signing-key fetch; Slack's limit is 3 s. No other `api` call happens before the acknowledgement | `chat_ack_seconds{platform}`; integration test |
| NFR2.4 | Chat notifications are prompt | A `notification.deliver` job is sent within 1 minute of being queued at p95 when Slack or Teams is reachable | job age at completion, `chat_deliveries_total{result}` |
| NFR4.1 | Fits the reference host | 100 people asking 1 question a minute each, at most (the answer limit is 60 a minute per organisation), adds under 5% CPU and 150 MB memory for the `chatbot` copy; the `chatbot` is stateless apart from 5-minute caches, so a second copy runs without changes (NFR4) | `chatbot` load scenario in CI with stand-ins (60 questions a minute for 2 minutes, step 1 p95 under 5 s) |

## Summary

- The first reply within 5 s for 95% of questions, the AI answer within 10 s, as U14 set.
- Events acknowledged within a second, well inside Slack's 3 s.
- One small `chatbot` copy is enough for 100 people.
