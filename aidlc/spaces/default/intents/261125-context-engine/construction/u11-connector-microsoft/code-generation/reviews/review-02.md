## Review

**Verdict:** READY
**Reviewer:** aidlc-architecture-reviewer-agent
**Date:** 2026-12-08T15:30:00Z
**Iteration:** 2
**Verdict Dictated:** no

### Findings

| ID | Severity | Location | Finding | Required action | Status |
|---|---|---|---|---|---|
| R-01 | Major | connectors/src/microsoft/chats.ts > channelChanges (and the "Deviations" entry "Page size" in code-summary.md) | A channel is read to the end of its 30-day window with no check on `budget.full()`, so one `listChanges` call can return far more than `pageSize` (default 100) changes: one per thread. BR3.4 says each call returns at most `pageSize` changes. This is not only a rule deviation. `pageCheckBody` in `api/src/ingestion/wire.ts` accepts at most 500 entries and the worker sends the page as it is. A busy channel with more than 500 threads in the first sync's 30 days would therefore be refused by api on every attempt, and that scope could never sync. The summary leaves this "for the person to decide", but it breaks a stated rule and can fail outright. | Stop inside a channel when the page is full and keep the position (the Graph skip token or the last root id) in the cursor, as the drive pass does; or at the least cap a call below the 500-entry limit and carry the rest forward. Add a test with more than `pageSize` threads in one channel. | Resolved (reviewer) |
| R-02 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u11-connector-microsoft/code-generation/code-summary.md > Deviations "Unverified Accept type" | The summary says the `application/vnd.microsoft.graph.transcript+text` Accept type "could not be checked" and must be checked before release. The approved plan (Decisions, Transcripts) records it as taken from Microsoft Learn's calltranscript-get page. The two records contradict each other, and the fake in the tests encodes the same assumption, so the test cannot catch a wrong type. | Make the summary match the plan, or, if the type is still unconfirmed, say so in the plan too and name an owner for the pre-release check. | Resolved (reviewer) |
| R-03 | Minor | connectors/src/microsoft/chats.ts > channelChanges resume | When a channel pass stops early (45 s or a full page) the next call starts that channel again from its newest message, because only `chatPosition` (the channel index) is kept. Reports are idempotent, so nothing is lost, but one very large channel can use the whole 45 s each call without moving past its first pages. | Resolved by the position kept for the Major finding above. | Resolved (reviewer) |
| R-04 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u11-connector-microsoft/code-generation/code-generation-plan.md > Step on failed renew | The plan says that after a failed renew fallback "the next plan subscribes afresh"; the code plans `renew` again (which falls back to subscribe). The behaviour is sound, since `expiresAt` of the dead row stays inside the renew window and the fallback runs again, but the plan text and the code differ. | Record the departure in the plan and summary (the summary already does), so the written design matches the code. Not a defect. | Resolved (reviewer) |
| R-05 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u11-connector-microsoft/functional-design/entities.md > MicrosoftCursor attributes and cursor budget; connectors/src/microsoft/cursor.ts > encodeCursor | `chatPage` is a new cursor field but is not in the entity or in its stated budget. The budget already uses about 3,550 of 4,000 characters in the worst case (20 drive tokens), and `chatPage.position` may take up to 2,000 more. `encodeCursor` cuts only `meetSeen`; when that is not enough it throws `positionsTooLong`, and the same cursor would fail on every retry. Real Graph page tokens are short and a scope with 20 drives plus a long chat token is unlikely, so this is not a defect today. | Record `chatPage` in the entity and its budget line (later, with the person's approval of design edits). Optionally lower the 2,000-character cap, or add a test of a full-size cursor with a long `chatPage`. | New |
| R-06 | Minor | connectors/src/microsoft/chats.ts > readConversation resume by offset | The known limit is judged harmless in the stated case: a new thread shifts items down, so one reported thread is reported again (idempotent upsert). The reverse case is possible but rare: if an item already passed is deleted between calls, the items after it shift up and one unreported item can be passed over. An edited item moves to the top, so it is re-reported on the next pass. This is not a blocker. | Note the limit in code-summary.md (deletion case) so the owner knows it; no code change required. | New |

> R-01 Reviewer note: `readConversation` in `connectors/src/microsoft/chats.ts` checks `budget.full()` before each item and after each page, and keeps `chatPage` (Graph page position and items done). A call can no longer exceed `pageSize`, so the 500-entry refusal in `wire.ts` is unreachable from this path. The 75-thread test (30/30/15, each thread once) covers it.

> R-02 Reviewer note: code-summary.md now says the Accept type is the one the approved plan records from Microsoft Learn, so the two records agree.

> R-03 Reviewer note: The position in `chatPage` is kept, so a large channel resumes where it stopped instead of restarting from its newest message.

> R-04 Reviewer note: code-summary.md "Failed renewal" records the departure from the plan with its reasons. Leaving the approved plan unedited is acceptable; the summary is the record of the departure.

### Validation Tool Results

| Tool | Result | Interpretation |
|---|---|---|
| npx vitest run --coverage.enabled=false connectors/test/microsoft | PASS: 16 files, 125 tests | The Microsoft test directory passes. The developer's 153 presumably includes the api, db and worker U11 tests, which I did not run. |
| Code read of chats.ts and cursor.ts | `chatPage` schema is strict (position at most 2,000, offset at most 1,000); the 4,000-character check is unchanged and still applies | Consistent with the cursor check; the entity and budget text were not updated (Minor above). |

### Summary

The paging fix resolves the Major: no call now returns more than `pageSize` changes, with the place kept in `chatPage` and the position test passing. The repeat of one thread is harmless; the remaining points (undocumented `chatPage` in the entity and cursor budget, a rare skip after a deletion) are Minor.
