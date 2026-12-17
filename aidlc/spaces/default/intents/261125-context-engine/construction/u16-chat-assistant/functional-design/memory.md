<!-- INVARIANT: examples are single-line HTML comments so a fresh template parses to total=0 (MEMORY_EMPTY). Do NOT un-comment or split across lines. t100 guards this. -->
> This file is kept up to date automatically while the stage runs.

## Interpretations
<!-- example: 2026-05-29T10:14:32Z — chose REST over GraphQL; the consuming team only needs CRUD, revisit if subscriptions land -->
- 2026-12-16T13:50:16Z — the "quote" in AC4.2.1 is the top search result's text read through `GET /items/{id}`, because `SearchResult` carries a title but no text.
- 2026-12-16T13:50:16Z — chat delivery reaches only people who have messaged the bot once: Teams can only send a direct message with a stored conversation reference, and Slack's look-up by email would need an extra scope; one rule for both platforms.

## Deviations
<!-- example: 2026-05-29T10:14:32Z — skipped the optional caching layer the stage prose suggested; the dataset is small enough that it adds risk -->

## Tradeoffs
<!-- example: 2026-05-29T10:14:32Z — picked TDD over BDD this run; the team is unit-first and the domain is well-understood -->
- 2026-12-16T13:50:16Z — worker to chatbot hop for notification delivery: keeps every Slack and Teams call (and the bot keys) in the chatbot, at the cost of one extra internal call per message; the alternative put platform clients and keys in the worker too.
- 2026-12-16T13:50:16Z — the old `POST /chat-workspaces` body (typed workspace id, no keys) is replaced, a breaking change recorded in breaking-ignore.txt: it had no client, and typing an id the platform can report is error-prone.

## Open questions
<!-- example: 2026-05-29T10:14:32Z — confirm the retention window with compliance before the next stage hardens the schema -->
