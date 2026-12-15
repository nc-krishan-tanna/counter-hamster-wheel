# Performance Design: U19 u19-web-change-admin

Implements `nfr-requirements/performance-requirements.md` and the load rows of `scalability-requirements.md`. There is no load-time target for the screens (NFR Requirements Q3), so nothing here budgets download size or first paint.

## Bounded server work (NFR4.1, NFR4.2)

| Route | Bound | How it stays fast |
|---|---|---|
| `GET /dead-letters` | 50 a page, at most 100 | Keyset paging on failed time and id over the existing job tables, filtered by organisation |
| `GET /invitations` | 50 a page, at most 100 | Keyset paging on sent time; pending only |
| `GET /directory` | 20 results | Name prefix match on people and groups of the organisation, using an index on lower-cased name |
| `GET /users/{id}/ownership` | 20 titles plus two counts | Counts and titles from existing owner and party indexes |
| `GET /proposals?proposer=me` | existing paging | Uses the proposer column already indexed for proposals |

NFR4.2's 300 ms is checked by design, not by a timing test: each new query is covered by an index, and the route tests assert each query's plan uses an index (no sequential scan on a table that grows with the organisation). Timing tests are left out because they fail at random on shared CI machines.

## Calls from the screens (NFR4.3, NFR4.4)

| Call | When | Back-off |
|---|---|---|
| Impact preview `POST /assessments` | 3 s after typing pauses, only when title, content, type or links changed | After a `429`, none until `Retry-After`; the last preview stays with "May be out of date" |
| Draft save `POST/PUT /drafts` | 2 s after typing pauses, only when the form changed since the last save | After a `429` (U6 allows 120 a minute per organisation), wait for `Retry-After`, then save; leaving the page still asks first |
| Proposal assessment reload `GET /proposals/{id}` | every 5 s while the assessment is null, for at most 1 minute | Stops when the screen closes |
| Session check `GET /me` | on tab focus and every 5 s while the session-ended banner shows | Stops when signed in |
| Sign-up address check `GET /signup/address-availability` | 300 ms after typing pauses, only when the address matches the pattern | After a `429`, waits for `Retry-After` |

At most one request of each kind is in flight per screen. A newer one replaces an older one that is still waiting, and the older answer is ignored.

## Stateless pieces (NFR4.5, NFR4.6)

The web app is static files in the web container. The new routes keep no state in the api process. The logo lives in the object store and its row in the database.

## Sources

- `construction/u19-web-change-admin/nfr-requirements/performance-requirements.md`, `security-requirements.md`, `tech-stack-decisions.md`.
- `construction/u19-web-change-admin/functional-design/functional-spec.md` (WF2 to WF4, WF8, CC1 to CC14).
- `inception/contract-design/contract-summary.md` (paging, assessment limit).
- Existing limits: `api/src/access/rate-limits.ts` (`assessmentPreview` 30, `draftWrite` 120 a minute per organisation).
