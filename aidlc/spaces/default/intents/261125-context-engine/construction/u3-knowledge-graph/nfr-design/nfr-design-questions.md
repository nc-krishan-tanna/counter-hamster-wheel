# NFR Design Questions — U3 knowledge graph

U3's NFR requirements (`../nfr-requirements/`) fix the targets and the stack (PostgreSQL full-text search, traversal as SQL, no Rust). One design choice is open; the rest are settled with the defaults in the summary at the end.

## Q1. [Tech lead] How should the whole-map data (`GET /v1/graph`) be served at 10,000 items?

The 3D map (U18) loads every item and link at once, and must arrive within 2 s at p95 (NFR3.1). At 10,000 items and 30,000 links that is several megabytes before compression.

A. One response holding only what the map draws (id, title, type, status, owner ids, context, links), compressed, with an ETag that changes whenever any item or link changes; the browser reuses its copy until then. Details are fetched per item when opened.
B. Paged responses the map stitches together (for example 2,000 items per page), so the first page shows quickly and the rest stream in.
C. A precomputed snapshot refreshed after every approval and stored in the database, served as-is.
X. Other (please specify)

[Answer]: B

## Consolidated Summary Confirmation

Your answer:
- Map data (Q1): the graph is served in pages of 2,000 items with their links, cursor-paged in a stable order (approval time, then id), so the map shows the first page quickly and streams in the rest. Every page of one load is read as at the same moment (the time the first page was asked for), so an approval during loading never gives a half-old, half-new map. The 2 s target applies to the first page; the whole map at 10,000 items arrives within 5 s.

How I will settle the rest, unless you say otherwise:
- Search: a stored `tsvector` per item's current version (title weighted highest, then why, content and text fields), a GIN index, English rules, ranked by match; archived items excluded by the index condition.
- Traversal: indexes on links by (organisation, from item) and (organisation, to item) for live links; depth 1 and 2 as two indexed joins; the context chain as one recursive query stopping at 50 steps.
- Point in time: each version and link carries its approval time and removal time, indexed, so "as at time T" is one indexed query.
- Who may approve: one query walks the context chain and gathers owners; nothing cached, so changes apply at once.
- History is insert-only (grants plus a refusing trigger, as in U2); row-level security on every new table; the system role is never used by U3.
- Applying a change locks the item row; "in context" changes also take the organisation's context lock (a transaction-scoped advisory lock), so loops cannot form under concurrency.
- Metrics and alerts as in the NFR requirements, read through U2's `/alerts`.

Does this all look correct before I generate the artifact?

- Looks correct
- Request changes

[Answer]: Looks correct
