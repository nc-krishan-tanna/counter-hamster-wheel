## Review

**Verdict:** READY
**Reviewer:** aidlc-architecture-reviewer-agent
**Date:** 2026-12-14T14:12:01Z
**Iteration:** 1
**Verdict Dictated:** no

### Findings

| ID | Severity | Location | Finding | Required action | Status |
|---|---|---|---|---|---|
| R-01 | Minor | api/src/query/routes.ts > `limit()` called in the `POST /conversations`, `POST /conversations/{id}/messages` and `POST /query/answers` handlers | The 60 a minute organisation limit is charged before `requirePerson` runs in the conversation service. A service account or chat identity with read access can call `POST /conversations` (refused 403) and still use up the organisation's Ask budget, so real people get 429. | Run the person check before `limit()` for the two conversation routes (for example, check `principal.kind` in the route first), or record that service accounts sharing the budget is accepted. | New |
| R-02 | Minor | api/src/query/conversation.ts > `save()` catch of Postgres `23505` | Every unique violation inside the turn transaction is reported as `conflict` with the "already replied" detail. Today only the `responds_to` index can raise it (the conversation row is locked, so `(conversation_id, position)` cannot collide), but a unique violation from `createDraftInTransaction` would be reported as a double reply. | Match on the constraint name `conversation_messages_one_reply` before mapping to `alreadyReplied`; rethrow other `23505` errors. | New |
| R-03 | Minor | code-summary.md > Key decisions 2 and 7; api/src/query/conversation.ts > `classify`, `changeReply` | Deviation 2 (classification failure returns `unavailable` with results) follows the functional spec WF3 step 3 over the performance design and is justified. Deviation 7 passes `deadline.left()` to U5, which can be under 1 s; U5 then returns its own `unavailable` assessment and the impact reply still goes out with it. That is acceptable, but no test of that path is named in the summary. | Add one test that a near-exhausted deadline gives an impact reply with an `unavailable` assessment, or record the behaviour in the functional spec. | New |

### Validation Tool Results

| Tool | Result | Interpretation |
|---|---|---|
| `aidlc engine sensor-traceability --stage code-generation` | `{"pass":true,"gaps":[],"orphans":[],...,"findings_count":0}` | Traceability is complete. |
| `npx vitest run --coverage.enabled=false u14.test` | 13 files, 100 tests passed | Confirms the summary's U14 test claim. |
| `npm run typecheck` | clean (`tsc --noEmit`, no errors) | Confirms the summary. |
| `npm run lint` | clean (`eslint .`, no output) | Confirms the summary. |
| `e2e/w-knowledge-query.u14.test.ts` | Not run (needs the live stack) | Disclosed in the summary and left to Build and Test; not a blocker. |

### Summary

I tried to break the security and transaction points and could not. Role checks are present (Reader refused for drafts, Admin-only settings, people-only conversations), and conversations are hidden from everyone but their owner (a not-found for every reason). The four new tables have row-level security and grants for the API role only. Citations are kept only if they name an item that was sent to the model. One turn is one transaction with the conversation row locked, plus a partial unique index on `responds_to` that enforces BR5.4. The 28 s deadline, the separate ask pool and the blank-`q` 422 on `/query/search` (recorded in contract-summary C1 and C2) all match the design. The deviations are justified by the functional spec, and the three findings above are minor.
