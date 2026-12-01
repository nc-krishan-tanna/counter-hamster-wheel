# Observability Requirements — U2 identity, admin and organisations

Requirement NFR13 (`inception/requirements-analysis/requirements.md`): every service has a health check, and error rate and latency are measurable. U2's metrics go on `api`'s existing `/metrics` (contract C8 in `inception/contract-design/contract-summary.md`). Labels carry organisation ids, methods and outcome codes only, never an email or name (`security-requirements.md` NFR6.1).

| ID | Requirement | Pass/fail check |
|---|---|---|
| NFR13.1 | Counters: sign-ins by method (password, google, microsoft) and outcome (ok, refused, locked, provider-unavailable); lockouts; rate-limit refusals by limit; suspended-organisation refusals | Test: each case moves its counter |
| NFR13.2 | Histograms: per-request access check duration (NFR2.1) and password sign-in duration (NFR2.2) | Present on `/metrics` |
| NFR13.3 | Email jobs: sent, retried, dead-lettered by email kind; a dead letter count above zero raises the existing dead-letter alert (C3) | Test with the provider stubbed down |
| NFR13.4 | Operator actions: support sessions opened and support reads, by organisation id; suspensions and reactivations | Test: each action moves its counter |
| NFR13.5 | Logs record each refusal with its problem code and the request id, never the credential, email or reason text | Covered by NFR6.1's marker test |

## Sources
- `inception/requirements-analysis/requirements.md` (NFR13).
- `inception/contract-design/contract-summary.md` (C3, C8).
- `performance-requirements.md`, `security-requirements.md`.
