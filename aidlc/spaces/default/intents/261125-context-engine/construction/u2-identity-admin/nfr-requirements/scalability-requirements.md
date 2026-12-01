# Scalability Requirements — U2 identity, admin and organisations

Requirement NFR4 (`inception/requirements-analysis/requirements.md`) sizes each organisation at 100 people on one host, with stateless web and API services so a second copy runs without code changes. The hosted service's total capacity is still open (requirements A8). U2 keeps its state in PostgreSQL so it never pins a request to one copy.

| ID | Requirement | Pass/fail check |
|---|---|---|
| NFR4.1 | Sessions, rate-limit counters, lockout counters and invitation state are kept in PostgreSQL, not in `api` memory, so two `api` copies give the same answers | Test: sign in through copy 1, call through copy 2; reach a rate limit split across both copies |
| NFR4.2 | Each organisation supports at least 1,000 people, 100 groups and 50 service accounts without a change to the design; the hosted service supports at least 100 organisations on one database before its capacity target is set (A8) | Load test seeded at these sizes meets the performance targets in `performance-requirements.md` |
| NFR4.3 | Scheduled work is enqueued once per active organisation (`../functional-design/rules.md` BR6.7), so adding an organisation adds jobs, never a longer single job | Test: with 3 active and 1 suspended organisations, one scheduler run enqueues 3 jobs |

## Sources
- `inception/requirements-analysis/requirements.md` (NFR4, A8).
- `../functional-design/rules.md` (BR6.7).
