<!-- INVARIANT: examples are single-line HTML comments so a fresh template parses to total=0 (MEMORY_EMPTY). Do NOT un-comment or split across lines. t100 guards this. -->
> This file is kept up to date automatically while the stage runs.

## Interpretations
<!-- example: 2026-05-29T10:14:32Z — chose REST over GraphQL; the consuming team only needs CRUD, revisit if subscriptions land -->
- 2026-12-07T12:00:00Z — Drive external ids are file:<actAs>:<fileId> (transcripts meet:<organiser>:<documentId>) because fetchDocument gets no scopes and must know whom to read as (BR2.6)
- 2026-12-07T12:00:00Z — used the BR1.2 bad-key wording from rules.md ("not a Google service account key") over the security design's "refused or deleted" wording
- 2026-12-07T12:00:00Z — BR5.7 renew plan always carries a fresh pushToken and callbackUrl; the stored token only changes when the worker reports subscribed

## Deviations
<!-- example: 2026-05-29T10:14:32Z — skipped the optional caching layer the stage prose suggested; the dataset is small enough that it adds risk -->
- 2026-12-07T12:00:00Z — three U8 tests (push-setup.u8, sync.u8, routes.u8) assumed test-fixture was the only registry entry; they now pick it by kind, and what they check is unchanged
- 2026-12-07T14:00:00Z — review fix 1: time limit now checked per page item and per parents lookup; a part-handled page is resumed via cursor.pageResume (feed, size, done, last id), the first item of each call always finishes
- 2026-12-07T14:00:00Z — review fix 3: a feed with no token in the incremental phase switches the listing back to full for that feed only (cursor.fullFeeds)
- 2026-12-07T12:00:00Z — subscription id fits 4 to 5 distinct-person feeds in 400 characters, not the 6 the plan estimated; subscribe refuses beyond that before opening any channel

## Tradeoffs
<!-- example: 2026-05-29T10:14:32Z — picked TDD over BDD this run; the team is unit-first and the domain is well-understood -->
- 2026-12-07T12:00:00Z — each listing call reads at least one page even past the 45-second budget so a slow Google still makes progress
- 2026-12-07T14:00:00Z — review fix 2: the last change for a file in one call replaces the earlier one in place, so counts and order stay stable
- 2026-12-07T14:00:00Z — a resumed page that no longer matches its recorded last id is handled again in full; duplicates are idempotent upserts, nothing is lost
- 2026-12-07T12:00:00Z — meetSince is set to the start of the call completing a pass; the 24-hour lookback covers the gap
- 2026-12-07T12:00:00Z — fetchDocument and unsubscribe confirm their people in the Directory (extra requests) so only confirmed people are ever acted as

## Open questions
<!-- example: 2026-05-29T10:14:32Z — confirm the retention window with compliance before the next stage hardens the schema -->
- 2026-12-07T12:00:00Z — Drive may expect the same pageSize when a page token is reused; the listing varies it with remaining room, untestable against the fake
- 2026-12-07T12:00:00Z — NFR1.2 transcript latency with push active (up to 15 minutes) and Meet access through domain-wide delegation remain open for the person
- 2026-12-07T14:00:00Z — review finding 4 kept as is: fetchDocument checks the file:<actAs> person only against the Directory, not the chosen scopes; closing it needs a C4 change passing scopes
- 2026-12-07T12:00:00Z — sync.u8 "worker killed between object writes and commit" failed once with connection-busy under parallel load, then passed; looks timing-dependent
