<!-- INVARIANT: examples are single-line HTML comments so a fresh template parses to total=0 (MEMORY_EMPTY). Do NOT un-comment or split across lines. t100 guards this. -->
> This file is kept up to date automatically while the stage runs.

## Interpretations
<!-- example: 2026-05-29T10:14:32Z — chose REST over GraphQL; the consuming team only needs CRUD, revisit if subscriptions land -->
- 2026-12-15T15:00:08Z — Q3 "same way github works": read as a repeat of approved content being already "in main", so it adds a sighting (strength) instead of a proposal; open proposals gain the source like +1s; settled the rejected case and the meaning of strength with two follow-ups.
- 2026-12-15T15:00:08Z — Q1 "else Admins": realised through U6's existing pool for unowned items (Approvers and Admins), rather than a new Admins-only party.
- 2026-12-15T15:20:00Z — Review R-04: "Seen in N places" stays visible to everyone (Follow-up 1), but a sighting's title, link and excerpt were never reviewed into the item, so they show only to Admins and the item's owners.
- 2026-12-15T15:00:08Z — Author matching uses U8's free-text author against active members' verified emails, exact and case-insensitive; a display name never matches.

## Deviations
<!-- example: 2026-05-29T10:14:32Z — skipped the optional caching layer the stage prose suggested; the dataset is small enough that it adds risk -->
- 2026-12-15T15:00:08Z — U9 is a service unit but adds small display pieces (excerpt, unsure mark, "Seen in N places") to U19's existing review screens, since AC1.6.2 is about what Priya sees; no frontend-components.md.
- 2026-12-15T15:00:08Z — Q4 keeps text past U8's 7-day purge while extraction waits: U8's purge job changes to skip versions with a waiting or reading run.

## Tradeoffs
<!-- example: 2026-05-29T10:14:32Z — picked TDD over BDD this run; the team is unit-first and the domain is well-understood -->
- 2026-12-15T15:00:08Z — Changed-part detection reuses U8's passage hashes (ReadPassage) instead of diffing text, so no source text is kept between versions; cost: a reworded passage is read again in full.
- 2026-12-15T15:00:08Z — Joining an open proposal records a sighting rather than a new revision, so approvals already given are not reset.

## Open questions
<!-- example: 2026-05-29T10:14:32Z — confirm the retention window with compliance before the next stage hardens the schema -->
