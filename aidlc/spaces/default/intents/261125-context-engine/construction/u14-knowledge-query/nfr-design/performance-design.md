# Performance Design — U14 knowledge query

Designs for the targets in `../nfr-requirements/performance-requirements.md` (NFR2.1 to NFR2.7). Workflows WF1 to WF7 are in `../functional-design/functional-spec.md`. Answers are `Q<n>` in `nfr-design-questions.md`.

## One deadline per request

Every model-backed request starts a deadline of 28 s when it arrives, 2 s inside the 30-second caller time-out of contract C1. Each model call gets the smaller of its own budget and the time left, passed to U4's `complete` as its time-out. When the time left is under 1 s, no further model call starts and the request replies with what it has (search results and `unavailable`). This bounds a conversation turn with several calls (classify, then answer or draft, then U5's assessment), which the NFR Requirements review found unbounded.

| Call | Own budget | On time-out |
|---|---|---|
| `search-terms` | 1.5 s (NFR2.4) | Search the question's own words |
| `answer` | 25 s (NFR2.5) | `unavailable` with the search results |
| Conversation classify (`answer` task, classify schema) | 4 s | Treat the message as a question (WF3) |
| `draft` (WF4) | 10 s | `unavailable`; no draft, the person may retry |
| U5 `ImpactAssessment.assess` (WF4) | time left | U5's own `contradiction-check-unavailable` result |
| `summarise` (WF5) | 15 s (NFR2.7) | `unavailable`; history shown without a summary |

```ts
// interface-level: the deadline helper every U14 workflow uses
const deadline = startDeadline(28_000, now);
const words = await ai.complete('search-terms', input, { timeoutMs: deadline.budget(1_500) });
```

## Search path (NFR2.1, NFR2.2)

- Search goes through U3's `KnowledgeGraphReader.search` on its GIN full-text index; U14 adds no query of its own.
- Owner names and pending labels for the top results are fetched in one batched query each, never one per result.
- Role checks use U2's `Access.canRead` on the batch; unreadable items are removed before the top 8 are taken, so filtering never empties a page that had readable results further down: the search asks U3 for up to 50 and U14 keeps the first 8 readable.
- No cache: results must reflect approvals at once, and search is already within budget at 10,000 items. `shortcut: no result cache, add one only if NFR2.1 fails in the load test`.

## Model calls in parallel

None: each call needs the one before it. Search words feed search; search feeds the answer. The classify call is skipped when the person used the explicit "Describe a change" action in the web Ask screen.

## AI call slots for answers (Q1)

U4 caps each organisation at 4 model calls in flight per `api` copy. U14's `search-terms` and `answer` calls run in a separate pool of 6 slots, so a burst of assessments or summaries never takes the slots people's questions need. Conversation classify uses the answer pool; `draft` and `summarise` use the shared pool. When the answer pool is full, the request replies `unavailable` with the search results at once (no queueing), and `ce_ai_calls_total{outcome="busy"}` records it.

This is an additive change to U4's `complete`: an optional `pool: 'ask'` option, backed by a second `createCallSlots(6)` instance in the gateway. Other callers are unchanged.

## Life summaries (NFR2.7)

The stored summary is served when its `historyMark` still matches the item's latest history entry (one indexed lookup). It is rebuilt only on a read after the history changes, never in the background.

## Sources
- `../nfr-requirements/performance-requirements.md`, `../nfr-requirements/tech-stack-decisions.md`.
- `../functional-design/functional-spec.md` (WF1 to WF5), `inception/contract-design/contract-summary.md` (C1 time-outs, C5).
