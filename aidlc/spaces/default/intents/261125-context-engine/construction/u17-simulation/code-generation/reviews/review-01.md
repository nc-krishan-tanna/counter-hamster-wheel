## Review

**Verdict:** READY
**Reviewer:** aidlc-architecture-reviewer-agent
**Date:** 2026-12-10 (the dispatch brief carried no `Date for this review:` line, so only the session date is given)
**Iteration:** 1
**Verdict Dictated:** no

### Findings

| ID | Severity | Location | Finding | Required action | Status |
|---|---|---|---|---|---|
| R-01 | Major | aidlc/spaces/default/intents/261125-context-engine/construction/u17-simulation/code-generation/traceability.json > coverage entries NFR5.4, BR1.4, BR3.3 | All three are marked `OK`. The code summary admits NFR5.4 is untested and BR3.3's "how many were left out" is only logged. `scenario.ts` computes `leftOut` and writes it to the log only. `ScenarioRun` has no field for it, so a person never learns that a scenario ignored items past 50. The NFR5.4 target (`scenario.u17.test.ts`) has no test for it. BR1.4 is met only trivially, since the U3 reader has no role gating for items. | Change those three entries to a partial or gap status, with the reason. Settle BR3.3 now: either add an optional `itemsLeftOut` count to `ScenarioRun`, the OpenAPI schema and the entities, or amend BR3.3 to say the count is logged only. Record NFR5.4 and BR1.4 as open with U2/U3 as owner. | New |
| R-02 | Major | api/src/simulation/scenario.ts > buildSet (`sent = order.slice(0, SIM_LIMITS.setItems)`, `leftOut`) | Truncation at 50 items is silent for the user, and for the model too. The prompt says nothing about omitted items, so a walkthrough can look complete while missing rules. The test "at most 50 items" asserts the cap but not that the omission is reported anywhere a person sees it. | Return the count in the run (see the first finding) and add a test that asserts it. Optionally tell the model that N items were not included. | New |
| R-03 | Minor | api/src/simulation/convert.ts > convertSandbox, `openSandbox` inside the conversion transaction | BR2.5 says a conversion attempt renews the expiry. A refused attempt (BR4.4 409, or a proposal-path 422) rolls back the `last_used_at` update with everything else. A person who keeps hitting a refusal gets no renewal and can lose the sandbox 24 hours after the last successful use. | Either accept this and say so in the plan, or renew expiry in a small separate statement before the main transaction. Add a test for the chosen behaviour. | New |
| R-04 | Minor | api/src/simulation/start-timer.ts > tick (`activeOrganisations`) | The sweep visits only active organisations. Expired sandboxes of a suspended or deactivated organisation are never deleted, though BR2.5 says "deleted for good". They stay unreadable because every read checks `expires_at`, but the content stays stored. | Sweep every organisation that has rows, or record the limit and say who removes the rows on deactivation. | New |
| R-05 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u17-simulation/code-generation/code-summary.md > Deviations 6 and `source-manifest.json` | Concurrent sweeps and real model time-outs were not tried. This is disclosed. The concurrent same-key conversion race is covered by a test. The `contract-summary.md` change is not in `source-manifest.json` `writes`. It is an additive C1 note, consistent with U5, U7 and U8. | Add `contract-summary.md` to the manifest, or say that shared-contract notes are outside it. Do not treat the timeout gap as blocking. | New |

### Validation Tool Results

| Tool | Result | Interpretation |
|---|---|---|
| `npx vitest run --coverage.enabled=false u17.test` | PASS: 9 files, 80 tests, 0 failures (I ran it) | Matches the summary. Tests use a real Postgres and the stub model. The conversion, rollback, idempotency, concurrent-key, expiry and isolation tests assert real outcomes. |
| Wider suite, typecheck, lint, `check:isolation`, e2e | Not re-run | I only read the code summary's claims. The e2e file needs the container stack and was not executed, as disclosed. |

### Summary

The code does what BR1 to BR4 and NFR5.1 to NFR5.3, NFR5.5, NFR5.6, NFR6.1, NFR9 and NFR14 ask. Tenant isolation comes from row-level security plus creator-only lookups that return 404. Conversion is atomic. A same-key repeat is answered before the sandbox lookup, and a concurrent same-key call is handled. The `propose()` split is behaviour-preserving. The expiry sweep is correct and idempotent. READY with two Majors, both about disclosure rather than defects: traceability overstates coverage, and the BR3.3 left-out count is never shown to the person. Fix both before the Unit's pull request is merged.
