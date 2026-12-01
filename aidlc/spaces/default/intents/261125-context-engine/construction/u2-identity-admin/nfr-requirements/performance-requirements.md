# Performance Requirements — U2 identity, admin and organisations

U2 sits on every request: each one resolves the organisation, the caller and the effective role (`../functional-design/functional-spec.md` W3). Its own operations (sign-in, Admin changes) are infrequent. Targets are measured on the 100-person reference host of requirement NFR4 (`inception/requirements-analysis/requirements.md`). Answers are in `nfr-requirements-questions.md` (summary).

| ID | Requirement | Pass/fail check |
|---|---|---|
| NFR2.1 | The per-request organisation, identity and effective-role check adds at most 5 ms at p95 to every API and MCP request, so the 5-second answer target (NFR2) keeps its budget for search and the AI model | Load test at 100 people's typical load: p95 of the check's own timing (a histogram metric) at or below 5 ms |
| NFR2.2 | Password sign-in completes within 1 second at p95, not counting time spent at Google or Microsoft for single sign-on | Load test: p95 of `POST` sign-in at or below 1 s |
| NFR2.3 | Admin reads (people list, settings, Admin activity, support log) return a page within 1 second at p95 with 1,000 people and 10,000 activity entries | Load test with seeded data |
| NFR2.4 | Invitation, verification and reset emails are handed to the mail provider within 1 minute of the request at p95 when the provider is up | Metric: time from job creation to provider acceptance |

## Sources
- `inception/requirements-analysis/requirements.md` (NFR2, NFR4).
- `../functional-design/functional-spec.md` (W1, W2, W3).
- `nfr-requirements-questions.md` (summary).
