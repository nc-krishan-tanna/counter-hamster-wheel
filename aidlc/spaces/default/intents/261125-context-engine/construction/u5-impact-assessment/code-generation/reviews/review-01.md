## Review

**Verdict:** READY
**Reviewer:** aidlc-architecture-reviewer-agent
**Date:** 2026-12-02T11:40:24Z
**Iteration:** 1
**Verdict Dictated:** no

### Findings

| ID | Severity | Location | Finding | Required action | Status |
|---|---|---|---|---|---|
| R-01 | Minor | api/src/impact-assessment/assess.ts > `assess`, the `within(deps.gateway.forOrganisation(...).complete(...))` call (about lines 188-196) | The model call is not wrapped in a try/catch. U4's `complete` reads the organisation's model settings from the database before it does anything else (`api/src/ai-gateway/complete.ts` `complete`, the `withOrganisation(... getConfig)` call), and that read can reject. When it does, `assess` rejects: the preview answers 500 instead of the "contradiction-check-unavailable" result, and a later U6 job gets an exception instead of a result. The U3 reads in the same function are guarded; this call is not. | Catch a rejection from the gateway call, log only the error code and name as the read path does, and return `unavailable()`. Add a test with a gateway that throws. | New |
| R-02 | Minor | api/src/impact-assessment/assess.ts > unavailable result; api/src/impact-assessment/types.ts > `Assessment` | The unavailable result looks the same whether the model was unavailable, returned invalid output, or the 40-second deadline passed. The design says a background retry after invalid output counts as an attempt toward the dead-letter limit, while "unavailable" retries are not counted (rules.md BR2.3, BR5.2). U6 cannot tell the two apart from the result, so it cannot apply that difference. | Add an optional field to `Assessment` (for example `unavailableReason: 'unavailable' \| 'invalid-output' \| 'deadline'`), additive in C7 and C1, set from `result.status`, and test it. Or record in the C7 contract that U6 treats every unavailable result as uncounted. | New |
| R-03 | Minor | api/src/impact-assessment/assess.ts > `changeSchema.links`; api/openapi/v1.yaml > `ProposedChange.links` | `links` has no maximum length, either in the zod schema or in the OpenAPI schema. A 256 KB body can carry several thousand distinct item ids, all passed to one depth-2 `neighbours` call and one `getItems` call. The Limits table has no limit for links, so this is an unbounded input on a path with a 30-a-minute budget. The returned `directlyAffected` and `oneLinkFurther` lists are also unbounded for a hub item. | Cap `links` per change (for example 50, in zod and in OpenAPI) and say so in the Limits table. Decide whether the result lists need a cap, and record the decision. | New |
| R-04 | Minor | e2e/w-assessment.u5.test.ts (not run); code-summary.md > Results | The end-to-end test was not run, so nothing shows that the live path works from the containers. The path is: `POST /v1/assessments` through the app's real model settings, and the `/settings/risk` save. The unit and isolation tests cover each part against Postgres with the stub provider. | Run the test through the recorded Construction Verification Command before the checkpoint and add the result to code-summary.md. | New |
| R-05 | Minor | api/src/impact-assessment/repo.ts > `saveRiskSettings` | The old values in the Admin activity entry come from a read that takes no lock. Two Admins saving at the same moment can both record the same "old" values. The design accepts last write wins and requires both saves to be logged; both are, but the old and new values may not chain. | Lock the row for the read (`FOR UPDATE`, or read after the upsert using `RETURNING`), or note in the design that the old values may be stale under concurrent saves. | New |

### Validation Tool Results

| Tool | Result | Interpretation |
|---|---|---|
| `npx vitest run --coverage.enabled=false u5.test` (run by me) | PASS: 10 files, 74 tests | Matches the builder's report. The full suite, coverage (92.49% overall, 99.22% for the module), typecheck, ESLint and Prettier were reported by the builder and not re-run by me. |
| `npm run check:isolation` | Not re-run; builder reports PASS | The isolation test file exists for all three routes and `risk_settings`; I read the check's changes and they are sound. |
| End-to-end test `e2e/w-assessment.u5.test.ts` | Not run (needs the stack built from containers) | Listed as a Minor finding for the person to weigh; it is not grounds for NOT-READY. |

### Summary

I found no Critical or Major problems. The code follows the plan and the rules. Organisation and role come from the signed-in principal. Reads go through U3 only, inside one read-only transaction for the request's organisation. The prompt puts all content in U4's data section. Contradictions naming an unsent item are dropped and counted. Logs carry ids and counts only. The migration has row-level security and `ce_api`-only grants, and it keeps every existing Admin activity action. The risk rules match BR3.1 to BR3.5. The 12 listed deviations are reasonable. The open items are Minor hardening: a guard on the gateway call, a distinguishing field for U6, a cap on `links`, and an end-to-end run.
