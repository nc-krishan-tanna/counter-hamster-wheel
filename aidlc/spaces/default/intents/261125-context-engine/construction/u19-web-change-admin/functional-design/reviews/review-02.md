**Verdict:** READY
**Reviewer:** aidlc-architecture-reviewer-agent
**Iteration:** 2
**Verdict Dictated:** no

### Review

### Findings

| ID | Severity | Location | Finding | Required action | Status |
|---|---|---|---|---|---|
| R-01 | Major | aidlc/spaces/default/intents/261125-context-engine/construction/u19-web-change-admin/functional-design/functional-spec.md > WF1 step 1, WF8, Contract changes (`GET /signup/address-availability`, `hosted` on `/organisation/public`) | The contract summary says the bare service address serves only the sign-up page and `POST /signup`. WF1 loads `GET /organisation/public` first and gets `hosted` from it, but on the bare address no organisation resolves and `api/src/routes/u2.ts` answers `not-found`. So the sign-up page (S14) cannot learn it is hosted, and the new availability route is a second operation at an address where the contract allows one. A bad or unknown organisation sub-address has no defined screen either. | Define how the app tells the bare address from an organisation address (host check or a build setting) and how S14 knows it is hosted without `/organisation/public`. Either amend the contract summary to allow the availability route at the bare address (with its rate limit and no organisation data leaked) or drop the live check and rely on the 422 from `POST /signup`. Add the "organisation not found" screen. | Resolved (reviewer) |
| R-02 | Major | aidlc/spaces/default/intents/261125-context-engine/construction/u19-web-change-admin/functional-design/functional-spec.md > Decisions Q3, WF2 step 4, WF4 step 5 vs AC6.1.3 | AC6.1.3 says unsaved text is not lost when the session expires. The design accepts losing up to 2 seconds of typing, and the traceability marks AC6.1.3 OK. Google and Microsoft sign-in are full-page redirects, so the "dialog over the current screen" and "retry the failed action once" cannot work for them. The in-memory form is lost on navigation. | Hold the unsaved form in memory and re-save it after sign-in, or make social sign-in in the dialog run in a popup. If any loss is accepted, record it as a deliberate deviation from AC6.1.3 and change the traceability status. State how the failed action is retried after a redirect. | Resolved (reviewer) |
| R-03 | Major | aidlc/spaces/default/intents/261125-context-engine/construction/u19-web-change-admin/functional-design/functional-spec.md > WF4 intro and Submit; frontend-components.md > ItemEditor | Revise mode uses a draft as the working copy, but `DraftInput` in v1.yaml holds only `kind`, `itemId`, `changes` and `reason`, with no proposal id. Reopening `/drafts/<draftId>` or resuming after expiry cannot tell it is a revision. Submit would then call `POST /drafts/{id}/submission` and create a duplicate proposal instead of `PUT /proposals/{id}`. | Specify how revise mode is stored and recovered, for example a `proposalId` carried in `changes` or added to `DraftInput`, or use a route like `/proposals/<id>/revise`. Define reload and resume behaviour, and what happens if the proposal is withdrawn meanwhile. | Resolved (reviewer) |
| R-04 | Major | aidlc/spaces/default/intents/261125-context-engine/construction/u19-web-change-admin/functional-design/functional-spec.md > WF1 step 5, WF7, Contract changes (first-run progress) | An Admin is sent to S12 whenever `setupCompletedAt` is absent. Every existing organisation, including the team's own live copy and orgs created by earlier units, has no such value. After upgrade every Admin would be forced into first-run setup. | Specify the default for existing organisations (backfilled as complete, or only a fresh self-hosted or hosted sign-up starts at not-complete) and note the migration in the contract change. | Resolved (reviewer) |
| R-05 | Major | aidlc/spaces/default/intents/261125-context-engine/construction/u19-web-change-admin/functional-design/functional-spec.md > Contract changes | Ten new routes and fields are added to endpoints owned by U2, U6 and U8, plus the logo upload with SVG sanitising. Only some request and response shapes are given. Missing: dead-letter fields and error codes, `/directory`, `/users/{id}/ownership` and `/invitations` response shapes, and logo error codes. The spec does not say that `api/openapi/v1.yaml`, `operator.yaml` and the contract summary are updated, or whether the server work follows TDD with RLS tests in this unit. | Give each new route a short request and response shape and error list. State that the OpenAPI files and contract summary are updated in this unit, and list the server tests (RLS, role, isolation) the code stage must write first. | Resolved (reviewer) |
| R-06 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u19-web-change-admin/functional-design/functional-spec.md > WF1 order | The sign-in check (step 2) comes before the first-run check (step 3). On a fresh self-hosted install a visitor with no session always reaches sign-in and never S12. | Check `setupOpen` before sign-in. | Resolved (reviewer) |
| R-07 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u19-web-change-admin/functional-design/frontend-components.md > SignUpPage validation | The component says address is 3 to 40 characters "the contract's pattern". `/signup` in v1.yaml gives only minLength 1 and maxLength 40, with no pattern. `adminEmail` also has no sign-in method field. | State the rule's source. Align it with U2's server rule, or mark the extra checks as client-only and rely on the server 422. | Resolved (reviewer) |
| R-08 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u19-web-change-admin/functional-design/functional-spec.md > Screens (path routing) | The move from hash routing to path routing changes the existing `web/src/App.tsx` and U1 pages, tests and links. The spec does not say how existing links and the social-login return paths are kept. | Note the migration of the U1 routes and tests, and keep `#/` links working or redirect them. | Resolved (reviewer) |
| R-09 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u19-web-change-admin/functional-design/functional-spec.md > WF4 step 4 | The impact preview uses `POST /assessments`, limited to 30 calls a minute per organisation. A 1-second debounce across several editors will often hit the limit. The fallback text exists but it is the common case. | Raise the debounce, add a manual "Check impact" action, or document the limit as accepted. | Resolved (reviewer) |
| R-10 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u19-web-change-admin/functional-design/functional-spec.md > Decisions table Q3 row and Editor state machine | The Q3 row still says up to the last 2 seconds of typing can be lost on expiry, but WF2 step 4 now keeps everything in memory. The Editor diagram and its text fallback still show a "SignInDialog" state, while WF2 uses a banner and a new tab. | Reword the Q3 effect (text is lost only if the tab is closed before sign-in) and rename the editor state to the banner and new-tab flow. | New |
| R-11 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u19-web-change-admin/functional-design/functional-spec.md > CC11 and WF8 step 3 | CC11 answers `422` for an address that does not match the sign-up pattern, but the as-you-type check fires while the address is still partial (under 3 characters), which would produce 422s. | State that the client only calls CC11 once the address matches the pattern. | New |

> R-01 Reviewer note: WF1 step 1 now falls back to CC10 `GET /signup` to learn it is at the hosted bare address, CC11 covers availability as a listed contract change, and an "organisation not found" screen is defined.

> R-02 Reviewer note: WF2 step 4 keeps the form in memory, signs in in a new tab (works for redirects), and repeats the refused save once. Q3 wording is now stale, see the new Minor finding.

> R-03 Reviewer note: `proposalId` on `DraftInput` (CC13) makes revise drafts recoverable; submission replaces the proposal; `409` when it is no longer revisable and the draft is kept.

> R-04 Reviewer note: Forward-only migration sets `setupCompletedAt` for every organisation that already has an Admin.

> R-05 Reviewer note: CC1 to CC14 each have request, answer and errors; OpenAPI and contract-summary updates and test-first rule are stated. CC8 and CC9 error lists are thin but adequate.

> R-06 Reviewer note: `setupOpen` is checked in step 1, before the session.

> R-07 Reviewer note: Rule sourced to the contract summary and U2's `validateAddress`, marked early feedback only.

> R-08 Reviewer note: Hash links are redirected to paths; tests updated in this unit; Caddy fallback described.

> R-09 Reviewer note: Debounce raised to 3 s, only on changed inputs, with `Retry-After` handling and a stale marker.

### Validation Tool Results

| Tool | Result | Interpretation |
|---|---|---|
| Manual check of `api/openapi/v1.yaml` and `api/src/routes/u2.ts` | `/organisation/public`, `/signup`, `/setup` exist; the new fields and routes are listed under Contract changes | Cross-references resolve. |
| traceability.json spot check (AC6.1.3, AC2.9.3, AC6.7.3) | Marked OK, backed by the revised spec | Coverage is honest. |

### Summary

All nine prior findings are fixed, and two Minor inconsistencies remain that do not block code generation.
