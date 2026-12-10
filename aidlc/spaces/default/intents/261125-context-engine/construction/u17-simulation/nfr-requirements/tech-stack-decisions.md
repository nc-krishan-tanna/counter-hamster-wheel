# Tech Stack Decisions — U17 simulation

U17 adds no container, service or dependency. It is TypeScript inside `api`, on the stack U1 to U5 use (Node.js, Fastify, Kysely, PostgreSQL, zod, Vitest). Rule IDs are `BRx.y` in `../functional-design/rules.md`.

| Area | Choice | Why | Alternatives rejected |
|---|---|---|---|
| Language | TypeScript strict in `api`; no Rust crate | Time goes on waiting for the database and the model, so Rust gains nothing; one language keeps the build simple | Rust native module (build cost for no speed gain) |
| Reads | U3's `KnowledgeGraphReader` (`neighbours`, `getItems`) in process | Contract C7; no direct table access to another unit's data | Querying U3's tables directly |
| Assessment | U5's `ImpactAssessment.assess` with subject `sandbox` | Contract C7; the sandbox must use the same assessment (FR4.4) | A second, simulation-only assessment |
| Model call | U4's `AIGateway.complete` with task `scenario` and a zod output schema | Contract C5; U4 already validates output and handles timeouts | Calling a provider directly |
| Storage | Two tables, `sandbox_sessions` and `scenario_runs`, in the existing database with row-level security; the changes and the assessment are stored as JSON | Same pattern as U1 to U5; the sandbox is read whole and never searched | A cache or key-value store (a new service to run for no gain) |
| Expiry | A recurring `sandbox.expire` job in U8's job runner, at least hourly; expired rows are also treated as missing when read | The job runner already exists (C6); a sweep that lags never shows an expired sandbox | A database-side scheduler (cloud or extension specific) |
| Rate limit | U2's `rate_limit_counters` table | Already shared by all `api` copies | A per-process counter (wrong with two copies) |
| Proposal path | The existing proposal path, split into a part that runs inside a caller's transaction and the current entry point | Lets conversion raise proposals and delete the sandbox together (BR4.3) | A second, copied proposal path |
| Metrics | `sandbox_created_total`, `scenario_duration_seconds{status}` histogram, `scenario_citations_dropped_total` counter, on `api`'s metrics endpoint, no organisation label | Time and dropped citations are measured with no target before the MVP | — |
| Tests | Vitest with U4's stub provider, tests first, 80% line coverage, the hidden-instruction suite (NFR5.5) | Deterministic, no keys in CI | Real-provider tests in CI |

## Requirements carried by these choices

| ID | Requirement | Pass/fail check |
|---|---|---|
| NFR10.1 | An unavailable model never blocks the sandbox: a sandbox is still made with an "assessment unavailable" result, and a scenario answers `unavailable` (BR2.3, BR3.6); a failed conversion rolls back and leaves the sandbox (BR4.3) | Tests with the stub provider down; a forced proposal failure leaves the sandbox and no proposal |
| NFR11.1 | U17's code is written tests first with at least 80% line coverage; CI blocks a failing merge | Vitest coverage; CI |
| NFR12.1 | U17 adds no container and no cloud dependency | Compose files unchanged by U17 |
| NFR13.1 | Sandbox creation, scenario time and dropped citations are on `api`'s metrics endpoint, with no organisation or content | Metrics test |
| NFR4.1 | U17 keeps no state in the process: every sandbox lives in the database, so a second `api` copy serves the same sandboxes | Test: create on one app instance, run a scenario on another |

## Sources
- `../functional-design/functional-spec.md`, `../functional-design/rules.md`.
- `inception/contract-design/contract-summary.md` (C5, C6, C7).
- `inception/requirements-analysis/requirements.md` (NFR4, NFR10 to NFR13).
