# Tech Stack Decisions — U4 AI gateway

U4 adds no container and no service. It is TypeScript inside `api`, on the stack U1 to U3 already use (Node.js, Fastify, Kysely, PostgreSQL, Vitest). Answers are `Q<n>` in `nfr-requirements-questions.md` and in `../functional-design/functional-design-questions.md` (FD Q<n>).

| Area | Choice | Why | Alternatives rejected | Source |
|---|---|---|---|---|
| Reaching models | Vercel AI SDK (`ai`, Apache 2.0) with its provider packages for Anthropic, OpenAI, Google and Mistral, and its OpenAI-compatible provider for self-run and other endpoints. Exact versions pinned; upgraded on purpose | Many providers and open-source runtimes behind one interface; structured output built in; runs in our process, so nothing extra for self-hosters; follows the project rule to use proven libraries | LiteLLM (an extra Python container for every install); our own adapters (code to keep current for every provider); hosted gateways such as Vercel AI Gateway (content would pass through a third party) | FD Q2, FD Q8 |
| Output schemas | zod, already in the repository; the SDK turns a zod schema into the provider's structured-output request and checks the reply. A failed check is mapped to `invalid-output`, with the SDK's own retry switched off | One schema language across U4 and its callers; no second validator | JSON Schema with Ajv (a second schema language beside zod) | BR3.5 |
| Connecting to self-run endpoints on the hosted service | Our own fetch function handed to the SDK's provider: resolves the name, checks every address (NFR5.4), connects to the checked address with TLS checked against the original name, refuses redirects, applies the call's abort signal and stops reading past 1 MB. The SDK is called with `maxRetries: 0` | The SDK accepts a custom fetch, which is where the address check and pinning can be guaranteed | Relying on a network-level egress block alone (not under our control on every host) | NFR5.4 |
| Key encryption | Node's built-in `crypto`, AES-256-GCM, a fresh 12-byte nonce per key, organisation and credential ids as additional data | Standard library, no dependency | libsodium (an extra native dependency for the same result); an external secret manager (another service for every install, FD Q5) | NFR5.1 |
| Storage | Two tables in the organisation's existing PostgreSQL database, `ai_model_configs` and `ai_provider_credentials`, with row-level security like every other organisation table | Same pattern as U1 to U3; nothing new to run or back up | — | NFR14.2 |
| Limits | Connection tests: the existing `rate_limit_counters` table (shared by all `api` copies). Concurrent calls: a counter per organisation in each `api` process. `shortcut: the call limit is per api copy, so with two copies an organisation can run 8 calls at once; move it to a shared counter if the hosted service runs more copies` | Reuses U2's limit mechanism; a concurrency count only matters while calls are running | A shared semaphore in the database for every call (a write per call for little gain at this size) | NFR5.7, Q2 |
| Metrics | `ai_call_duration_seconds{task, tier, outcome}` histogram and `ai_calls_total{task, outcome, reason}` counter on the existing `api` metrics endpoint, with no organisation label | Shows model health and the rate-limit rate without content or per-organisation detail | — | NFR13, NFR6.1 |
| Tests | Vitest with a stub provider (an in-process HTTP server speaking the OpenAI-compatible and Anthropic formats), tests first, 80% line coverage; no real provider in CI | Fast and deterministic; no keys in CI | Recorded real-provider replies (keys and fixtures to manage) | NFR11 |
| Rust | None in U4 | Network-bound; no speed to gain | — | team practice |

## Requirements carried by these choices

| ID | Requirement | Pass/fail check |
|---|---|---|
| NFR11.1 | U4's code is written tests first, with at least 80% line coverage; CI blocks a failing merge | Vitest coverage; CI |
| NFR12.1 | U4 adds no container and no dependency on one cloud provider; every supported provider is optional | Compose files unchanged by U4; the stub-provider tests run with no provider configured |
| NFR13.1 | The two AI metrics are on `api`'s metrics endpoint and carry no organisation or content | Metrics test |

## Sources
- `nfr-requirements-questions.md` Q1 to Q3; `../functional-design/functional-design-questions.md` Q2, Q5, Q8.
- `security-requirements.md`.
- `inception/requirements-analysis/requirements.md` (NFR5, NFR6, NFR11, NFR12, NFR13, NFR14).
- `aidlc/spaces/default/memory/project.md` (use established libraries).
