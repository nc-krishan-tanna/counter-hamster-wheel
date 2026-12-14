## Review

**Verdict:** READY
**Reviewer:** aidlc-architecture-reviewer-agent
**Date:** 2026-12-14T11:18:17Z
**Iteration:** 1
**Verdict Dictated:** no

### Findings

| ID | Severity | Location | Finding | Required action | Status |
|---|---|---|---|---|---|
| R-01 | Major | aidlc/spaces/default/intents/261125-context-engine/construction/u14-knowledge-query/functional-design/entities.md > LifeSummary.historyMark; rules.md > BR7.4; entities.md > SummaryEntry.kind | The reuse check compares only the latest version id, latest confirmation time and item status. SummaryEntry allows an `owners-changed` entry, and archive or owner changes that create no new version will not move that mark, so a stale summary can be served as current. | State exactly which history events feed the mark (owner changes, archive time, flag changes) or drop `owners-changed` from SummaryEntry.kind. Check against U3's history record that every summarised event type moves the mark. | New |
| R-02 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u14-knowledge-query/functional-design/functional-spec.md > WF3 steps 2 to 6, WF4 step 6 | There is no concurrency or retry story for a conversation. The person's message is stored before the model calls, so a 30-second time-out or the mockup's "Thinking... cancel" leaves a person message with no reply. Two parallel posts can race on position uniqueness and the 200-message limit. `POST .../messages` has no Idempotency-Key, so the contract's retry rule does not cover it. | Say how the position is assigned (row lock on the conversation), what a message without a reply looks like and whether a retry is safe, and how create-draft is made idempotent (the one-reply rule already helps). | New |
| R-03 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u14-knowledge-query/functional-design/entities.md > ConversationMessage.text (max 2000), proposedChange | Engine replies share the 2,000-character cap meant for the person's input, and answer length is not bounded in the AI task. `proposedChange.kind` is not limited to U6's Draft kinds (create, change, add-link, remove-link), and respondsTo has no error for a missing or non-impact target. | Set a separate max for engine text or truncate it. Limit the draft kind to U6's allowed set. Specify the error (422 or 404) for an invalid respondsTo. | New |
| R-04 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u14-knowledge-query/functional-design/functional-spec.md > WF3 step 3 | Classifying a message as question or change reuses the `answer` task, so there are up to three sequential model calls (search words, classify, answer) inside the 30-second budget. The time budgets are left to NFR Requirements. | Either add a dedicated classify task to C5 or confirm in NFR Requirements that the budgets fit. | New |
| R-05 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u14-knowledge-query/functional-design/rules.md > BR6.1 | Expiry deletes unsubmitted drafts that conversations created, including one the person is still editing in U6's editor. The interaction spec says drafts are kept 7 days, but the U6 rules read here have no draft-expiry rule of their own. | Add a note that the editor warns or handles a draft that has been discarded, or restate that the retention applies from the last message and not the last draft edit. | New |

### Validation Tool Results

| Tool | Result | Interpretation |
|---|---|---|
| aidlc engine sensor-traceability --stage functional-design | `{"pass":true,"gaps":[],"orphans":[],"missing_from_table":[],"missing_from_upstream_ids":[],"invalid_entries":[],"invalid_targets":[],"findings_count":0}` | Traceability is complete. |

### Summary

Cross-unit claims check out: U6's Draft has the fields U14 relies on, U6 creates gaps only on acceptance with an Idempotency-Key, and the AskConversation states match the WF4 flow. One real design gap remains (the life-summary history mark does not cover every history event type) plus several minor concurrency and bounds details, none of which stops implementation.
