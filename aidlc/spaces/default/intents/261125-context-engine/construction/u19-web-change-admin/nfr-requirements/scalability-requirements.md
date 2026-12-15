# Scalability Requirements: U19 u19-web-change-admin

| ID | Requirement | Pass criterion | Source |
|---|---|---|---|
| NFR4.5 | The web app holds no server state | It is static files served by the web container; a second copy needs no change | NFR4 |
| NFR4.6 | The new routes hold no local state | Everything they read or write is in the database or the object store, so a second api copy needs no change | NFR4 |

Load bounds for the new routes and the editor's background calls are NFR4.1 to NFR4.4 in `performance-requirements.md`.

## Sources

- `inception/requirements-analysis/requirements.md` (NFR4).
- `construction/u19-web-change-admin/functional-design/functional-spec.md` (deployment change, CC1 to CC14).
