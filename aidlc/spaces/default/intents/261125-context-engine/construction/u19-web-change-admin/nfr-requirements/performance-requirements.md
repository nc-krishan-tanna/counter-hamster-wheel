# Performance Requirements: U19 u19-web-change-admin

U19 is the change and admin screens of the web app and 14 small API additions (`functional-design/functional-spec.md`, CC1 to CC14). No project NFR sets a load-time target for these screens, and the person chose not to add one [Q3]. The rows below only bound the new server work and the screens' calls to the API, so they cannot overload it.

| ID | Requirement | Measure | Source |
|---|---|---|---|
| NFR4.1 | Every new list route is paged and bounded | `GET /dead-letters`, `/invitations` at most 100 a page (default 50); `GET /directory` at most 20 results; `GET /users/{id}/ownership` at most 20 titles | CC1, CC5, CC6, CC12; NFR4 |
| NFR4.2 | New read routes answer quickly on the reference host | 95% within 300 ms with an organisation of 100 people and 10,000 items | NFR4 (100-person organisation on one host) [assumption: same budget as the existing read routes] |
| NFR4.3 | The editor's background calls stay within the API's limits | Impact preview at most once per 3 s pause and only on changed input, paused until `Retry-After` after a 429; draft save at most once per 2 s pause | WF4; U5 limit of 30 assessments a minute per organisation |
| NFR4.4 | Screens poll only where the design says, and stop | Proposal assessment reload every 5 s for at most 1 minute; session-ended check every 5 s only while the banner shows | WF2, WF3 |

**No load-time target** [Q3]: screens are not measured for first-load time or download size. The editor and operator console are still separate screens, and nothing here asks for them to load first.

## Sources

- `construction/u19-web-change-admin/functional-design/functional-spec.md` (WF2 to WF4, CC1 to CC14).
- `inception/requirements-analysis/requirements.md` (NFR4).
- `inception/contract-design/contract-summary.md` (assessment limit, paging).
- Answers in `nfr-requirements-questions.md` [Q3].
