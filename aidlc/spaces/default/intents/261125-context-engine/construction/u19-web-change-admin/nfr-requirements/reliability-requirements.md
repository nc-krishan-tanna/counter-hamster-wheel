# Reliability Requirements: U19 u19-web-change-admin

| ID | Requirement | Pass criterion | Source |
|---|---|---|---|
| NFR10.1 | Typed text is never lost when a session ends | A test ends the session during an edit, signs in again in a second tab, and finds every typed character saved in the draft | NFR10; AC6.1.3; WF2 step 4 |
| NFR10.2 | A failing AI model or connection never stops reviewing or deciding | With the assessment unavailable, the proposal view still lists directly linked items and the decision can be submitted; with the AI model down, the editor still saves and submits | NFR10; AC2.9.3 |
| NFR10.3 | A decision or submission is never sent twice | Buttons are disabled while a request is in flight; a second decision gets "Already decided" from the server and the screen shows it | NFR10; AC2.8.2 |
| NFR10.4 | A changed proposal is never decided blind | Decisions carry the proposal's ETag; a refusal because it changed reloads the proposal and keeps the typed reason | NFR10; WF3 |
| NFR10.5 | A failed save is visible and retried | The editor shows "Not saved yet" and retries on the next pause; leaving the page asks for confirmation while anything is unsaved | NFR10; WF4 |
| NFR10.6 | Existing organisations keep working after the upgrade | The migration marks every organisation that has an Admin as set up; tests show an existing Admin is not sent to first-run setup | NFR10; CC8 |

## Sources

- `inception/requirements-analysis/requirements.md` (NFR10).
- `construction/u19-web-change-admin/functional-design/functional-spec.md` (WF2 to WF4, CC8).
- `inception/user-stories/stories.md` (AC6.1.3, AC2.8.2, AC2.9.3).
