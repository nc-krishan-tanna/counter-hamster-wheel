# Scalability Design — U14 knowledge query

Designs for `../nfr-requirements/scalability-requirements.md` (NFR4.1 to NFR4.4).

## Stateless service (NFR4.1)

U14 keeps nothing between requests in memory except the per-copy AI call slots of U4 (see `performance-design.md`). Conversations, summaries, settings and the rate-limit counter live in PostgreSQL, so any `api` copy can serve any turn. Two copies double the answer pool to 12 slots per organisation in total; that is accepted, as U4 already accepts it for its own pool.

## Load (NFR4.2)

- At 300 searches and 60 answers a minute, database work per answer is a handful of indexed queries; time is spent waiting on the model, which holds no database connection: the transaction that saves a conversation turn opens only after the model has replied.
- Connections come from the existing `api` pool; U14 adds none.

## Expiry in batches (NFR4.3)

The daily `conversation.expire` job selects expired conversation ids per organisation in batches of 200 (index on `(organisation_id, last_message_at)`), discards their drafts and deletes them in one short transaction per batch, so requests are never blocked for long.

## Bounded growth (NFR4.4)

- Conversations: deleted after the retention days; at most 200 messages each (BR5.6).
- Life summaries: one row per item (primary key `item_id`), replaced on rebuild.
- `ask_settings`: one row per organisation.

## Sources
- `../nfr-requirements/scalability-requirements.md`, `../functional-design/entities.md`.
