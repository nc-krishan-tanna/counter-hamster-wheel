# Performance Requirements — U14 knowledge query

Measured at the size in `scalability-requirements.md` on the reference host of requirement NFR4 (`inception/requirements-analysis/requirements.md`). Operations are the workflows in `../functional-design/functional-spec.md` (WF1 to WF7); rules are `BRx.y` in `../functional-design/rules.md`. Answers are `Q<n>` in `nfr-requirements-questions.md`.

How NFR2 (95% of answers through MCP, Slack and Teams within 5 seconds) applies here (Q1, Q3):
- Search, and any reply that needs no model (no readable result, so no-match), stays within 5 seconds.
- An answer the AI model writes gets 10 seconds at the 95th percentile, with the 30-second caller time-out of contract C1 as the hard limit.
- The 5-second promise of the stories is kept by replying in two steps (Q3). In Slack and Teams the chat bot (U16) first posts the best matching approved item from search alone (quote, owner, link, stale note), then the AI-written answer in the same thread. An MCP agent meets it through `search_knowledge` and `get_item`, which call no model (AC4.1.1). U14 adds no route for this: the first step is `GET /v1/query/search`, the second `POST /v1/query/answers`.

| ID | Requirement | Pass/fail check |
|---|---|---|
| NFR2.1 | Search (`GET /v1/query/search`, WF1), including labels and the role check on every result, returns within 1 s at p95, so the chat bot's first step fits inside 5 s with room for the chat platforms | Load test with 10,000 items in the organisation: p95 at or below 1 s |
| NFR2.2 | An answer with no readable search result (no-match without a model call, BR3.6) returns within 2 s at p95, the search-words call included | Load test with questions that match nothing, the stub model set to answer search words in 1 s |
| NFR2.3 | An answer the model writes (`POST /v1/query/answers`, WF2) returns within 10 s at p95 with the reference hosted model (Q1); U14's own work outside the two model calls takes at most 1.5 s at p95 | Load test with the stub model at 1 s for search words and 6 s for the answer: p95 at or below 10 s; U14's own time measured from the `ce_query_stage_seconds` metric |
| NFR2.4 | The search-words call has a 1.5 s budget; past it U14 searches the question's own words and carries on (BR2.1) | Test: stub model at 5 s for search words; the answer still completes and uses the question's words |
| NFR2.5 | The answer call has a 25 s budget, so U14 always replies before the 30 s caller time-out; past it the reply is "cannot answer right now" with the search results (BR3.7) | Test: stub model never answers; reply `unavailable` with results within 27 s |
| NFR2.6 | A conversation message (WF3, WF4) returns within 15 s at p95: the classify call plus WF2, or the draft call plus U5's assessment | Load test on `POST /v1/conversations/{id}/messages` with the stub model at 3 s per call |
| NFR2.7 | A stored life summary returns within 300 ms at p95; a new one, built by the model, within 15 s at p95 (WF5, BR7.4) | Load test with an item of 30 changes, stored and fresh |

## Sources
- `inception/requirements-analysis/requirements.md` (NFR2, NFR4); `inception/user-stories/stories.md` (AC4.1.1, AC4.2.1).
- `inception/contract-design/contract-summary.md` (C1 time-outs, C2, C5, C6).
- `../functional-design/functional-spec.md` (WF1 to WF5), `../functional-design/rules.md` (BR2.1, BR3.6, BR3.7, BR7.4).
