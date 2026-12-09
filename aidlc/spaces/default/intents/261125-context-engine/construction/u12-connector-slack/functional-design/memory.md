<!-- INVARIANT: examples are single-line HTML comments so a fresh template parses to total=0 (MEMORY_EMPTY). Do NOT un-comment or split across lines. t100 guards this. -->
> This file is kept up to date automatically while the stage runs.

## Interpretations
<!-- example: 2026-05-29T10:14:32Z — chose REST over GraphQL; the consuming team only needs CRUD, revisit if subscriptions land -->
- 2026-12-09T11:00:00Z — the signing secret is a required credential, not optional: it is always on the app's Basic Information page, and making it required avoids a C4 change for optional credential fields.

## Deviations
<!-- example: 2026-05-29T10:14:32Z — skipped the optional caching layer the stage prose suggested; the dataset is small enough that it adds risk -->
- 2026-12-09T10:50:00Z — my Q4 option A over-promised that deletions within the week are caught; polling cannot see a plain deletion or a late reply to an old thread. Raised it as follow-up Q5 instead of changing the answer silently; the person chose instant events (Q5 B).

## Tradeoffs
<!-- example: 2026-05-29T10:14:32Z — picked TDD over BDD this run; the team is unit-first and the domain is well-understood -->
- 2026-12-09T11:00:00Z — at most 100 chosen channels: each check reads every channel once and internal apps get about 50 history calls a minute, so 100 channels every 2 minutes is the ceiling.
- 2026-12-09T11:30:00Z — after review, cut to 50 channels: 100 used the whole history allowance and left nothing for second pages or retries.
- 2026-12-09T11:30:00Z — carried push changes go in a new U8 per-connection store rather than the job payload, because a push that arrives while a sync is queued or running queues no new job.
- 2026-12-09T11:00:00Z — checks stay every 2 minutes even with events on, because U8 cannot tell whether the Admin pasted the push address into Slack.

## Open questions
<!-- example: 2026-05-29T10:14:32Z — confirm the retention window with compliance before the next stage hardens the schema -->
- 2026-12-09T11:00:00Z — the Slack facts in functional-spec.md "Assumptions to confirm" need checking against Slack's documentation before Code Generation builds.
