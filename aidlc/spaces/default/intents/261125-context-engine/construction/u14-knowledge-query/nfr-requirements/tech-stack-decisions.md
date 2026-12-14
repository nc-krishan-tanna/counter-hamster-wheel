# Tech Stack Decisions — U14 knowledge query

U14 adds no container, service or dependency. It is TypeScript inside `api`, on the stack U1 to U6 and U17 use (Node.js, Fastify, Kysely, PostgreSQL, zod, Vitest, pg-boss for jobs, U4's gateway over the Vercel AI SDK). Design in `../functional-design/functional-spec.md` and `rules.md`; answers are `Q<n>` in `nfr-requirements-questions.md` and, for search, in `../functional-design/functional-design-questions.md` (Q4 there). Contracts are in `inception/contract-design/contract-summary.md`.

| Area | Choice | Why | Alternatives rejected |
|---|---|---|---|
| Language | TypeScript strict in `api`; no Rust | Time is spent waiting on the model and the database | Rust native module (build cost for no gain) |
| Search | U3's PostgreSQL full-text search (GIN index), reached through `KnowledgeGraphReader.search`, with AI search words first | Already built and indexed; no new storage (functional-design Q4) | Vector embeddings with pgvector (new index, embedding cost, re-embedding on every change) |
| Storage | New tables `conversations`, `conversation_messages`, `life_summaries`, `ask_settings` in the existing database with row-level security | Same pattern as U5, U6 and U17 | A separate store for chats (a new thing to run and secure) |
| AI calls | U4's `complete` with tasks `search-terms` (new, light tier), `answer`, `draft`, `summarise`, each with a zod output schema | Contract C5; callers never name a model | Calling a provider SDK directly |
| Two-step chat reply | No new U14 route: the chat bot calls `GET /v1/query/search` then `POST /v1/query/answers` (Q3) | Keeps U14 single-purpose; the first step needs no model | A streaming answer route (new contract, harder to test) |
| Rate limit | U2's `rate_limit_counters`, 60 a minute per organisation (Q2) | Shared by every `api` copy | A per-process counter |
| Expiry | `conversation.expire` job in the existing runner, daily, per organisation | Same pattern as U17's sandbox sweep | A database cron (no per-organisation setting) |
| Metrics | `ce_` metrics on the existing endpoint | NFR13 | A second metrics path |
| Tests | Vitest with U4's stub provider, tests first, 80% line coverage, a prompt-injection suite and isolation tests for every route and the job | NFR11, NFR5, NFR14 | Real-provider tests in CI |

## Requirements carried by these choices

| ID | Requirement | Pass/fail check |
|---|---|---|
| NFR11.1 | Tests are written first for every U14 layer, the unit's line coverage is at least 80%, and CI runs them on every change | Red outputs recorded in Code Generation; CI green; Build and Test coverage check |
| NFR12.1 | U14 adds no container and no cloud-specific dependency | No new service in the Compose file and no new package in `package.json` |

## Sources
- `inception/requirements-analysis/requirements.md` (NFR11, NFR12).
- `inception/contract-design/contract-summary.md` (C3, C5, C6, C7).
