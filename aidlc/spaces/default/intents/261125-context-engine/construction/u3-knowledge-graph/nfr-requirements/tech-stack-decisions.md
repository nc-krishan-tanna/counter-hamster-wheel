# Tech Stack Decisions — U3 knowledge graph

U3 keeps the stack U1 fixed and U2 extended (Node.js, Fastify, Kysely, PostgreSQL with row-level security, Vitest). Answers: `nfr-requirements-questions.md` Q1, Q2. Rules: `../functional-design/rules.md`.

## Choices

| Area | Choice | Why | Alternatives rejected | Source |
|---|---|---|---|---|
| Text search | PostgreSQL full-text search: a `tsvector` column on each item's current version, English configuration, GIN index, ranked with `ts_rank` | No extra service; runs under row-level security; meets 1 s at 10,000 items | pgvector now (needs U4's model first); Meilisearch or OpenSearch (one more container per install) | Q1 |
| Meaning-based search | Later, by U14, with pgvector inside PostgreSQL | Keeps one database; added once U4 exists | — | Q1 |
| Traversal | SQL in PostgreSQL: indexed link queries for depth 1 and 2, a recursive query for the context chain (stopping at 50 steps), point-in-time queries over version and link timestamps | Row-level security on every step; no new language, build, container or CI cost | A Rust module (security checks reimplemented; extra CI minutes and native builds; no visible speed-up at this size); committing U5 to Rust now | Q2 |
| Rust | None in U3; reconsidered only if a measured target in `performance-requirements.md` is missed | Team practice allows Rust where it pays | — | Q2 |

## Requirements carried here

| ID | Requirement | Pass/fail check |
|---|---|---|
| NFR11.1 | U3's code is written tests first, with at least 80% line coverage; CI blocks a failing merge (team practice) | Vitest coverage; CI |
| NFR12.1 | U3 adds no container and no dependency on one cloud provider | Compose file unchanged by U3 |
| NFR15.1 | U3 stores everything in the organisation's existing database, so the hosted service's data location (NFR15) is unchanged | No new storage in U3 |

## Sources
- `../../u1-walking-skeleton/nfr-requirements/tech-stack-decisions.md`.
- `inception/requirements-analysis/requirements.md` (NFR11, NFR12, NFR15).
- `nfr-requirements-questions.md` Q1, Q2.
