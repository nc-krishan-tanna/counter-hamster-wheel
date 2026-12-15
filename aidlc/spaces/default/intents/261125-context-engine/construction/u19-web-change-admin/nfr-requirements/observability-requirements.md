# Observability Requirements: U19 u19-web-change-admin

| ID | Requirement | Pass criterion | Source |
|---|---|---|---|
| NFR13.1 | The new routes are measured like every other route | Each appears in the api's existing request-count, error-rate and duration metrics under its route name | NFR13 |
| NFR13.2 | Failed background jobs can be seen | The Background jobs tab lists them (CC1); the existing dead-letter count metric stays the alert source | NFR13; R-04 |
| NFR13.3 | A person can report an error usefully | Error messages on screen show the request id from the problem answer, so support can find the server log line; no remote error reporting (NFR6.2) | NFR13, NFR6 |
| NFR13.4 | The web container's health is checked | The existing web health check stays; the page fallback (deployment change) must not answer the health path with the app | NFR13 |

## Sources

- `inception/requirements-analysis/requirements.md` (NFR13, NFR6).
- `construction/u19-web-change-admin/functional-design/functional-spec.md` (CC1, deployment change).
