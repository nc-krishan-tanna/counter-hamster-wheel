## Review

**Verdict:** NOT-READY
**Reviewer:** aidlc-architecture-reviewer-agent
**Date:** 2026-12-08T00:00:00Z
**Iteration:** 1
**Verdict Dictated:** no

### Findings

| ID | Severity | Location | Finding | Required action | Status |
|---|---|---|---|---|---|
| R-01 | Major | connectors/src/microsoft/chats.ts > channelChanges (and the "Deviations" entry "Page size" in code-summary.md) | A channel is read to the end of its 30-day window with no check on `budget.full()`, so one `listChanges` call can return far more than `pageSize` (default 100) changes: one per thread. BR3.4 says each call returns at most `pageSize` changes. This is not only a rule deviation. `pageCheckBody` in `api/src/ingestion/wire.ts` accepts at most 500 entries and the worker sends the page as it is. A busy channel with more than 500 threads in the first sync's 30 days would therefore be refused by api on every attempt, and that scope could never sync. The summary leaves this "for the person to decide", but it breaks a stated rule and can fail outright. | Stop inside a channel when the page is full and keep the position (the Graph skip token or the last root id) in the cursor, as the drive pass does; or at the least cap a call below the 500-entry limit and carry the rest forward. Add a test with more than `pageSize` threads in one channel. | New |
| R-02 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u11-connector-microsoft/code-generation/code-summary.md > Deviations "Unverified Accept type" | The summary says the `application/vnd.microsoft.graph.transcript+text` Accept type "could not be checked" and must be checked before release. The approved plan (Decisions, Transcripts) records it as taken from Microsoft Learn's calltranscript-get page. The two records contradict each other, and the fake in the tests encodes the same assumption, so the test cannot catch a wrong type. | Make the summary match the plan, or, if the type is still unconfirmed, say so in the plan too and name an owner for the pre-release check. | New |
| R-03 | Minor | connectors/src/microsoft/chats.ts > channelChanges resume | When a channel pass stops early (45 s or a full page) the next call starts that channel again from its newest message, because only `chatPosition` (the channel index) is kept. Reports are idempotent, so nothing is lost, but one very large channel can use the whole 45 s each call without moving past its first pages. | Resolved by the position kept for the Major finding above. | New |
| R-04 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u11-connector-microsoft/code-generation/code-generation-plan.md > Step on failed renew | The plan says that after a failed renew fallback "the next plan subscribes afresh"; the code plans `renew` again (which falls back to subscribe). The behaviour is sound, since `expiresAt` of the dead row stays inside the renew window and the fallback runs again, but the plan text and the code differ. | Record the departure in the plan and summary (the summary already does), so the written design matches the code. Not a defect. | New |

### Validation Tool Results

| Tool | Result | Interpretation |
|---|---|---|
| `npx vitest run --coverage.enabled=false connectors/test/microsoft` | PASS: 16 files, 123 tests | The connector unit tests pass. The db, api and worker tests need Docker and were not run here; their results come from the code summary only. |
| traceability target check (node script) | PASS: 60 of 60 ids covered, no missing OK target | Targets exist. A file's existence says nothing about whether it truly implements the id; the ones sampled did. |
| Coverage floor (80%) | Not run | The summary says coverage was not measured and is left to Build and Test. This is a gap to weigh, not a blocker. |

### Summary

The security-sensitive parts (pending push token, `clientState` check, fetch discipline, migration grants) match the approved design and the unit tests pass. The blocking concern is that `channelChanges` ignores the page budget, which breaks BR3.4 and can send api more than its 500-entry limit, failing the sync of a busy channel. Fix that, then it is ready.
