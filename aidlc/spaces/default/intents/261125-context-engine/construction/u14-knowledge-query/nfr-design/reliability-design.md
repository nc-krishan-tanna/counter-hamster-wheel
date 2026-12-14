# Reliability Design — U14 knowledge query

Designs for `../nfr-requirements/reliability-requirements.md` (NFR10.1 to NFR10.5).

## Degrading when the model fails (NFR10.1, NFR10.2)

Every U4 call returns a result, never throws, for `unavailable` (not configured, provider down, time-out, slots full) and `invalid-output`. U14 maps each to one fallback, with no retry inside the request:

| Step | Fallback |
|---|---|
| Search words | Search the question's own words |
| Answer | `unavailable` reply carrying the search results |
| Classify | Treat the message as a question |
| Draft | `unavailable`; the person can try again |
| Summary | `unavailable`; history listed without a summary |

No circuit breaker: U4 already returns `unavailable` at once when the model is not configured, and the deadline (performance design) bounds a slow provider. `shortcut: no breaker, add one in U4 if a slow provider shows up as many 25 s waits in ce_query_stage_seconds`.

## One transaction per turn (NFR10.3)

A conversation turn runs: read the conversation, call the model(s) outside any transaction, then open one transaction that re-checks the conversation is still the person's and alive, saves the person's message and the engine's reply, and, for a draft, calls U6's `createDraft` in the same transaction. A crash before commit leaves nothing; the person sees an error and sends again. Two concurrent turns on one conversation are serialised with `select ... for update` on the conversation row in that transaction; the 200-message limit is checked there too.

## Expiry job (NFR10.4)

- Runs daily on the existing job runner (C3) as `conversation.expire`, one job per organisation with the singleton key `conversation.expire:<organisation>:<date>`, so a rerun the same day is a no-op.
- Each batch: discard drafts through U6 (a draft already gone or already submitted is skipped), then delete the conversations. A crash mid-run leaves later batches for the rerun.
- Failures go to the runner's dead-letter queue and alert through its existing metrics.

## Summaries are never stale (NFR10.5)

A built summary is stored only on success, with the `historyMark` it was built from. A read compares the mark with the latest history entry first; when they differ, the old summary is never returned, whether the rebuild succeeds or not.

## Sources
- `../nfr-requirements/reliability-requirements.md`, `inception/contract-design/contract-summary.md` (C3, C5, C7).
