# Scalability Requirements — U14 knowledge query

Size from requirement NFR4 (`inception/requirements-analysis/requirements.md`): an organisation of 100 people on one host, with a second `api` copy able to run alongside. Design in `../functional-design/functional-spec.md`; answers are `Q<n>` in `nfr-requirements-questions.md`.

## Load assumed (per organisation)

| Measure | Assumption |
|---|---|
| Approved items | up to 10,000 (the map target of NFR3) |
| Answers and conversation messages | peak 60 a minute, the rate limit (Q2) |
| Searches | peak 300 a minute (search box, MCP agents, chat bot first step) |
| Conversations | up to 2,000 alive at once (100 people, 7-day retention) |
| Life summaries | one stored per item, rebuilt when its history changes |

## Requirements

| ID | Requirement | Pass/fail check |
|---|---|---|
| NFR4.1 | U14 holds no state in the process: conversations, summaries, settings and the rate-limit counter are in the database, so a second `api` copy needs no code change | Test: a conversation started on one `api` copy continues on a second; the limit is shared |
| NFR4.2 | Search at 300 a minute and answers at 60 a minute together keep NFR2.1 and NFR2.3 on the reference host | Combined load test at those rates |
| NFR4.3 | The expiry job handles 2,000 expired conversations per organisation in one run within 60 s, in batches of 200, without blocking requests | Test with 2,000 seeded expired conversations |
| NFR4.4 | Stored data grows only with conversations inside the retention window and one summary per item; no table grows without a bound | Test: after the job, rows left equal live conversations; summary rows never exceed items |

## Sources
- `inception/requirements-analysis/requirements.md` (NFR3, NFR4).
- `../functional-design/functional-spec.md` (WF1 to WF6), `../functional-design/entities.md`.
