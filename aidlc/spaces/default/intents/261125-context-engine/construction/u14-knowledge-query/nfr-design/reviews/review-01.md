## Review

**Verdict:** READY
**Reviewer:** aidlc-architecture-reviewer-agent
**Date:** 2026-12-14T11:36:59Z
**Iteration:** 1
**Verdict Dictated:** no

### Findings

| ID | Severity | Location | Finding | Required action | Status |
|---|---|---|---|---|---|
| R-01 | Major | aidlc/spaces/default/intents/261125-context-engine/construction/u14-knowledge-query/nfr-design/performance-design.md > AI call slots for answers (Q1); scalability-design.md > Stateless service | The answer pool of 6 slots per organisation per api copy cannot carry the stated load. At 60 answers a minute (NFR4.2, and the NFR5.7 limit of 60 a minute) with the load-test stub at 1 s for search words and 6 s for the answer (NFR2.3), calls in flight average about 7 (1 per second times 7 s). Conversation classify calls use the same pool and add more. On one copy, that is over 6, so the "busy" fallback (`unavailable`) fires at the design load. The NFR4.2 combined load test and the NFR2.3 p95 of 10 s would then fail, and the "doubling to 12 with two copies" note hides it. | Size the pool from the load (arrival rate times call time, with headroom), or say plainly that NFR4.2 holds only with N copies. Alternatively hold one slot per request rather than per call. Add the sizing arithmetic to the design. | New |
| R-02 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u14-knowledge-query/nfr-design/performance-design.md > Life summaries (NFR2.7) | A life summary is rebuilt on any read after the history changes. It is a model call on the shared pool of 4, and it is not covered by the answer rate limit. Concurrent reads of one changed item each start their own rebuild. A client reading many items can take shared slots that assessments need, which undermines the isolation claim in the logical-components blast-radius table. | Add a per-item single-flight or short lock for the rebuild, or count rebuilds against a limit. State the effect on the shared pool. | New |
| R-03 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u14-knowledge-query/nfr-design/reliability-design.md > One transaction per turn | The design says U6 `createDraft` runs "in the same transaction", but the logical-components table lists it only as an additive U6 interface, with no stated parameter for passing in a transaction. If the interface opens its own transaction, the atomicity claim of NFR10.3 does not hold. | State that `createDraft` and `discardDraft` accept the caller's transaction (organisation-scoped handle), or describe the compensation if they do not. | New |
| R-04 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u14-knowledge-query/nfr-design/observability-design.md > Alerts | No alert or metric covers a stuck expiry job, only a mention of the runner's dead-letter metrics. `ce_conversation_expired_total` has no "no expiries for N days" rule. NFR6.2 data lingers silently, although it is hidden at read time. | Add an alert on dead-letter growth for `conversation.expire`, or a rule for no batches in 2 days. | New |

### Validation Tool Results

| Tool | Result | Interpretation |
|---|---|---|
| aidlc engine sensor-traceability --stage nfr-design | `{"pass":true,"gaps":[],"orphans":[],"missing_from_table":[],"missing_from_upstream_ids":[],"invalid_entries":[],"invalid_targets":[],"findings_count":0}` | Traceability is complete; no structural gaps. |

### Summary

The design is implementable and its references resolve. The `askAnswer` limit entry is consistent with `LIMITS` in `api/src/access/rate-limits.ts`, and the call-slot pool reuses `createCallSlots`. The main concern is that the 6-slot answer pool is undersized for the 60-answers-a-minute target. The remaining items are minor. With one Major, the verdict is READY.
