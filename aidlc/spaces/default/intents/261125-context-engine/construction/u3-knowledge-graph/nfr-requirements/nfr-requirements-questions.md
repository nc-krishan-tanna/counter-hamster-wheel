# NFR Requirements Questions — U3 knowledge graph

U3 builds on U1's stack (Node.js, Fastify, Kysely, PostgreSQL with row-level security) and U2's request pipeline. The units file leaves two technical choices to U3: how text search works, and whether graph traversal is written in Rust (`inception/units-generation/unit-of-work.md`, Assumptions). Targets that follow from the requirements are listed in the summary at the end.

## Q1. [Tech lead] How should text search over approved knowledge work?

Search must cover approved, unarchived items the reader may see (U3 design BR8.2). U14 later adds AI answers, which usually need meaning-based ("semantic") search as well as word search.

A. PostgreSQL full-text search now (a search column per current version, ranked by match), with no extra service. Meaning-based search is added by U14 later, inside PostgreSQL with the pgvector extension, once the AI model connection (U4) exists.
B. Both now: full-text plus pgvector embeddings in U3. Needs an AI model to make embeddings before U4 is built.
C. A separate search engine (for example Meilisearch or OpenSearch) fed from PostgreSQL. One more container per install.
X. Other (please specify)

[Answer]: A

## Q2. [Tech lead] Should graph traversal be written in Rust?

U3's traversal is depth 1 or 2 from an item, the context chain walk (at most 50 steps), and the graph as it stood at a past time. U5 (impact assessment) is the other Rust candidate.

A. No Rust in U3. Traversal runs as SQL inside PostgreSQL (recursive queries over indexed links), which keeps row-level security on every step. Rust is reconsidered if a measured target is missed.
B. Rust now: a Rust module called from Node for traversal, reading links loaded from PostgreSQL. Row-level security must then be reapplied in our own code.
C. No Rust in U3, and decide now that U5 is the first Rust unit.
X. Other (please specify)

[Answer]: A

## Consolidated Summary Confirmation

Your answers:
- Search (Q1): PostgreSQL full-text search now, with no extra service; meaning-based search comes later with U14, inside PostgreSQL (pgvector), once U4's AI connection exists.
- Rust (Q2): no Rust in U3. Traversal, the context chain and the graph at a past time run as SQL in PostgreSQL, under row-level security; Rust is reconsidered only if a measured target is missed. No new container, CI job or hosting cost.

What I will assume unless you say otherwise:
- Size per organisation: 10,000 items, 50,000 versions, 30,000 links, contexts nested up to 10 deep.
- Speed at that size (p95): item read 300 ms; search 1 s (so answers keep their 5 s budget, NFR2); neighbours at depth 2, 100 ms; who-may-approve 50 ms; applying an approved change 500 ms; the whole map, or the map at a past time, 2 s (NFR3's list target).
- Search uses PostgreSQL's English word rules (so "approve" also finds "approved"); other languages still match whole words. A per-organisation search language is left for later.
- History, ownership changes, confirmations and type versions are insert-only for the `api` role, with a trigger refusing updates and deletes (NFR9), as U2 did for its records.
- Every new U3 table has row-level security, and each new route and job has an isolation test (NFR14).
- The deactivation job is idempotent and takes the item lock, so it can run twice or alongside an approval safely.
- Metrics: time to apply a change, search time, out-of-date refusals, and the number of unowned and stale items per organisation.

Does this all look correct before I generate the artifact?

- Looks correct
- Request changes

[Answer]: Looks correct
