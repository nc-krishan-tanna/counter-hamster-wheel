## Review

**Verdict:** READY
**Reviewer:** aidlc-architecture-reviewer-agent
**Date:** 2026-12-02T10:21:29Z
**Iteration:** 1
**Verdict Dictated:** no

### Findings

| ID | Severity | Location | Finding | Required action | Status |
|---|---|---|---|---|---|
| R-01 | Major | aidlc/spaces/default/intents/261125-context-engine/construction/u5-impact-assessment/nfr-design/security-design.md > Limits table, "Whole assessment" row | The 40-second deadline is described as "one abort signal through U3 reads and the U4 call". U3's reader as built (`api/src/knowledge-graph/reader.ts`: `getItems`, `neighbours`, `search`) takes only a transaction plus a few options and has no signal parameter, so the deadline cannot reach the U3 reads. Only U4 accepts a signal. Neither the design nor the C7 contract says who adds one. The design also never says how the database transaction the U3 reads need is scoped. Holding it open across the model call, up to 30 seconds, ties up a pooled connection per assessment. | State how the deadline is enforced. For example, check the signal between U3 reads and run each read under a statement timeout, or add an optional `signal` to the U3 reader as an additive C7 change owned by U3. Also state that the U3 reads run in a short transaction that is closed before the U4 call. | New |
| R-02 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u5-impact-assessment/nfr-design/security-design.md > Access, visibility bullet | The visibility claim holds against U3 BR8.1 and BR8.2. The reader's `visibleSources` only blanks a source excerpt for non-Admins, and `search` takes no role. But the design still leaves `actorRole` in `assess`, set from the credential or the proposal, and nothing uses it. U5 BR2.6, functional-spec workflow step 2 and NFR5.3 still say every U3 read uses the role. They were not updated, so a developer reading them will try to pass a role to reads that take none. `getItems` also returns archived items, and `currentItems` does not filter on status. U5 must therefore filter to unarchived items itself, which the design does not say. | Say what `actorRole` is for, or drop it from the contract. Mark BR2.6, the NFR5.3 text and functional-spec step 2 as superseded by this design. Add one line: U5 drops any archived item returned by `getItems`. | New |
| R-03 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u5-impact-assessment/nfr-design/security-design.md > Limits, final paragraph | The preview limit is named as the cost bound, but it applies only to `POST /assessments`. The in-process callers, U14 and U17 (draft and sandbox), are consumers of `assess` and are not covered by it. The design does not say whether they are rate-limited or share U4's per-organisation concurrency slots as the only bound. The new `assessment_preview` rule is also an edit to U2's `api/src/access/rate-limits.ts` `LIMITS` object, and the design does not name it as a cross-unit edit. | State that the cost bound for U14 and U17 calls is U4's slots and the 40-second deadline, or ask those units to apply the same counter. Name the `LIMITS` entry as a small additive edit to U2's file. | New |
| R-04 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u5-impact-assessment/nfr-design/security-design.md > Logging and audit | "One transaction" for the risk-settings save and its audit entry depends on U2's audit-log writer accepting the caller's transaction. The design does not name the writer or confirm it can join a transaction. I found no audit writer in `api/src` to check. | Name the U2 audit function and confirm it takes a transaction. If it does not, record the additive change needed in U2. | New |

### Validation Tool Results

| Tool | Result | Interpretation |
|---|---|---|
| No validation tools are listed for this stage. | Not run | Cross-references checked by hand. `traceability.json` covers NFR5.1 to NFR5.5, NFR6.1, NFR9.1 and NFR14.1, each with a target in `security-design.md`. The contract names (C1, C3, C5, C7) and the rate-counter and reader claims were checked against `reader.ts` and `rate-limits.ts`. |

### Summary

The design is implementable with one Major gap: the deadline mechanism does not reach the U3 reader, and the transaction scope around the model call is unstated. It is READY with at most two Majors, but the Major should be fixed at the gate. The visibility argument is sound against U3 as built. The leftover `actorRole` and the stale upstream wording are the main consistency risk.
