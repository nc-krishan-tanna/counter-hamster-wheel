# Reliability Requirements — U14 knowledge query

Requirement NFR10 (`inception/requirements-analysis/requirements.md`): a failing AI model does not stop answering from approved knowledge. Rules are `BRx.y` in `../functional-design/rules.md`; workflows are in `../functional-design/functional-spec.md`.

| ID | Requirement | Pass/fail check |
|---|---|---|
| NFR10.1 | With the model unavailable, not configured, timing out or returning invalid output, search still works, an answer replies "cannot answer right now" with the search results, and a life summary says so while the history stays readable (BR2.1, BR3.7, BR7.3) | Tests with U4's stub returning each `unavailable` reason and `invalid-output` |
| NFR10.2 | A failed model call is not retried inside the request; the caller may retry under the C1 rules. The search-words failure falls back to the question's words with no second model call | Test: one model call per step, counted on the stub |
| NFR10.3 | A conversation message and the engine's reply are saved in one transaction after the reply is known, so a crash or time-out leaves no half-answered turn; a draft is created in the same transaction as its `draft-ready` message | Test: fail the save after the model call; no person message is left without a reply and no draft without its message |
| NFR10.4 | The expiry job is idempotent and safe to rerun after a crash: a draft already gone is skipped, and a rerun on the same day deletes nothing more | Test: run the job twice and after a crash mid-batch |
| NFR10.5 | A failed life-summary build stores nothing; the previous stored summary is never served once the history has changed (BR7.4) | Test: history changes, model down; the route returns `unavailable`, not the old summary |

## Graceful degradation

| Dependency down | What still works |
|---|---|
| AI model | Search; answers as search results with "cannot answer right now"; no-match when nothing is found; history without a summary |
| U5 assessment | A described change shows what U5 returned (`contradiction-check-unavailable` included); the draft can still be made |
| Database | Nothing in U14; `api` readiness fails (C8) |

## Sources
- `inception/requirements-analysis/requirements.md` (NFR10); `inception/contract-design/contract-summary.md` (C1 retries, C3, C5).
- `../functional-design/rules.md` (BR2.1, BR3.7, BR6.1, BR7.3, BR7.4).
