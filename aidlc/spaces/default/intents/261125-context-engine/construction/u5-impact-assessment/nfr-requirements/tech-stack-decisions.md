# Tech Stack Decisions — U5 impact assessment

U5 adds no container, service or dependency. It is TypeScript inside `api`, on the stack U1 to U4 use (Node.js, Fastify, Kysely, PostgreSQL, zod, Vitest). Answers are `Q<n>` in `nfr-requirements-questions.md`.

| Area | Choice | Why | Alternatives rejected | Source |
|---|---|---|---|---|
| Language | TypeScript strict in `api`; no Rust crate | Time is spent waiting on the database and the model, so Rust gains nothing; one language keeps the build simple | Rust native module (build and binding cost for no speed gain) | Q1 |
| Reads | U3's `KnowledgeGraphReader` (`neighbours`, `getItems`, `search`) in process | Contract C7; no direct table access to another unit's data | Querying U3's tables directly (breaks module boundaries) | C7 |
| Model call | U4's `AIGateway.complete` with task `contradiction` and a zod output schema | Contract C5; U4 already validates output and handles timeouts | — | C5 |
| Storage | One table, `risk_settings`, in the existing database, with row-level security | Same pattern as U1 to U4 | — | NFR14.1 |
| Rate limit | U2's `rate_limit_counters` table | Already shared by all `api` copies | A per-process counter (wrong with two copies) | NFR5.2 |
| Metrics | `assessment_duration_seconds{subject, status}` histogram, `assessment_contradictions_dropped_total` counter, on `api`'s metrics endpoint, no organisation label | Assessment time is measured, no target before the MVP (U1 Q8, Q10) | — | NFR13 |
| Tests | Vitest with U4's stub provider, tests first, 80% line coverage, the hidden-instruction suite (NFR5.4) | Deterministic, no keys in CI | Real-provider tests in CI | NFR11, Q2 |

## Requirements carried by these choices

| ID | Requirement | Pass/fail check |
|---|---|---|
| NFR10.1 | An unavailable or failing model never blocks a proposal: the assessment returns the unavailable result and U6 retries it in the background (BR5.1, BR5.2) | Test with the stub provider down: the proposal is saved and shows "assessment unavailable" |
| NFR11.1 | U5's code is written tests first with at least 80% line coverage; CI blocks a failing merge | Vitest coverage; CI |
| NFR12.1 | U5 adds no container and no cloud dependency | Compose files unchanged by U5 |
| NFR13.1 | Assessment time and dropped contradictions are on `api`'s metrics endpoint, with no organisation or content | Metrics test |

## Sources
- `nfr-requirements-questions.md` Q1, Q2.
- `../functional-design/functional-spec.md`, `../functional-design/rules.md`.
- `inception/contract-design/contract-summary.md` (C5, C7).
- `inception/requirements-analysis/requirements.md` (NFR10 to NFR14).
