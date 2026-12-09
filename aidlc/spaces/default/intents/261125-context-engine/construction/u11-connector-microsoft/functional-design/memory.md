<!-- INVARIANT: examples are single-line HTML comments so a fresh template parses to total=0 (MEMORY_EMPTY). Do NOT un-comment or split across lines. t100 guards this. -->
> This file is kept up to date automatically while the stage runs.

## Interpretations
<!-- example: 2026-05-29T10:14:32Z — chose REST over GraphQL; the consuming team only needs CRUD, revisit if subscriptions land -->
- 2026-12-08T09:46:43Z — Q5 C (meetings by organiser and by channel): channel meetings are a separate meeting-kind option ('channelmeetings:'), not implied by choosing the channel's messages, so reading chat and reading transcripts stay separate choices (FR12.4).
- 2026-12-08T09:46:43Z — Q3 B (group chats by name): many group chats have no topic, so a group chat is offered when it has a topic or at least three members, labelled by its first three members when it has no topic. Found by going through active users' chats, capped at 20 seconds.
- 2026-12-08T09:46:43Z — A channel conversation (root plus replies) is one document and a group chat is one document per UTC day: chat has no threads, and a day keeps documents a readable size for U9.
- 2026-12-08T09:46:43Z — First listing reads 30 days of chat back, the same window as transcripts; full channel history could be very large.

## Deviations
<!-- example: 2026-05-29T10:14:32Z — skipped the optional caching layer the stage prose suggested; the dataset is small enough that it adds risk -->
- 2026-12-08T09:46:43Z — Folder options stop three levels below a library root and at a OneDrive's top-level folders; Q2 A asked for folders, but listing every folder in a tenant does not fit 2,000 options. A deeper folder is covered by choosing a parent.

## Tradeoffs
<!-- example: 2026-05-29T10:14:32Z — picked TDD over BDD this run; the team is unit-first and the domain is well-understood -->
- 2026-12-08T09:46:43Z — Chat uses one time watermark for every channel and chat instead of a delta token per conversation, so the 4,000-character cursor holds 200 conversations; cost is a 10-minute overlap of re-reads that U8 de-duplicates.
- 2026-12-08T09:46:43Z — Drive feeds capped at 20 (cursor budget for delta tokens) and push at 10 feeds (400-character subscription id). Revisit if Admins hit them.
- 2026-12-08T09:46:43Z — Graph validates the push address while a subscription is being created, before U8 holds the secret, and sends the token in the query. Chose two small additive U8 changes (query to verifyPush, handshake before the secret is stored) over dropping push.
- 2026-12-08T09:46:43Z — testConnection reads the token's granted permissions to name missing ones, instead of probing each API, so AC1.2.3's reason is exact.

## Open questions
<!-- example: 2026-05-29T10:14:32Z — confirm the retention window with compliance before the next stage hardens the schema -->
- 2026-12-08T09:46:43Z — Confirm in Code Generation against Microsoft's current docs: protected-API approval and metering for app-only Teams messages; the application access policy for transcripts; the channel event message for a saved transcript; delta token length; drive subscription lifetime. Listed in functional-spec.md.
