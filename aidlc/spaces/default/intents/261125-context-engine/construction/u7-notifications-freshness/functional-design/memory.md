<!-- INVARIANT: examples are single-line HTML comments so a fresh template parses to total=0 (MEMORY_EMPTY). Do NOT un-comment or split across lines. t100 guards this. -->
> This file is kept up to date automatically while the stage runs.

## Interpretations
<!-- example: 2026-05-29T10:14:32Z — chose REST over GraphQL; the consuming team only needs CRUD, revisit if subscriptions land -->
- 2026-12-02T13:55:00Z — "marked stale" (AC5.2.1) is read as U3's derived freshness, worked out on read; U7 stores no stale flag.
- 2026-12-02T13:55:00Z — agent owners get inbox entries like an owner (ownership model 5) but never email: service accounts have no email address.

## Deviations
<!-- example: 2026-05-29T10:14:32Z — skipped the optional caching layer the stage prose suggested; the dataset is small enough that it adds risk -->
- 2026-12-02T13:55:00Z — email goes through U2's existing email.send job (new kind notification) instead of notification.deliver, which stays for U16's chat delivery; reuses the send-time lookup, retries and metrics already built.

## Tradeoffs
<!-- example: 2026-05-29T10:14:32Z — picked TDD over BDD this run; the team is unit-first and the domain is well-understood -->
- 2026-12-02T13:55:00Z — one notification and one email per item per reminder, no digest; simplest, may be noisy for owners of many items.

## Open questions
<!-- example: 2026-05-29T10:14:32Z — confirm the retention window with compliance before the next stage hardens the schema -->
- 2026-12-02T13:55:00Z — no retention for notifications in U7; the table grows until someone decides one.
