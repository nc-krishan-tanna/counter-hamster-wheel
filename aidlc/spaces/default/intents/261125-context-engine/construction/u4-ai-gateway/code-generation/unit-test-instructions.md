# Unit Test Instructions — U4 AI gateway

## Framework and configuration

- Vitest with V8 coverage, root `vitest.config.ts` (U1): projects `db`, `api`, `worker`, `scripts` (node) and `web` (jsdom). U4 adds no runner configuration.
- Integration tests use a real PostgreSQL 16 from `@testcontainers/postgresql` (`test/postgres.ts`). Docker must be running. The database is never mocked.
- AI providers are never called. `test/stub-model-provider.ts` (plan Step 2) is an in-process HTTP server speaking the Anthropic and OpenAI-compatible formats, started per test file.
- Prerequisites: Node.js (`.nvmrc`), `npm ci` at the repository root, Docker running.

## Running this unit's tests

Every U4 test file is named `*.u4.test.ts`. From the repository root:

```bash
npx vitest run --coverage.enabled=false u4.test
```

Its exit code is the test result. It runs from Step 2 of the plan, before the first Red step.

The end-to-end check (`e2e/w-ai-settings.u4.test.ts`) runs with the recorded Construction Verification Command, which runs every file in `e2e/`.

## Expected coverage targets

- The project floor is 80% line coverage, overall and in `api`, `worker` and `web` (team Testing Contract). Build and Test measures it on the full suite; the command above does not judge it, and the threshold is never lowered.
- Test volume (Standard strategy): five to eight tests per component (schema, repository, sealing, address guard, calls, settings and connection test, routes, worker client, migrate checks, `set-env-key.sh`), plus one isolation test per new route. About 75 tests.

## Mocking and stubbing

- Database: never mocked.
- Providers: the stub provider only; no network access to real providers, and only obviously fake keys (`test-key-not-real-...`), so the secret scan stays clean.
- DNS: the address guard takes a resolver function; tests pass a stub resolver. TLS pinning is tested against the stub provider's self-signed certificate with a test-only CA.
- Time: `vi.useFakeTimers()` for windows and deadlines where real waiting would slow the suite; the stalled-reply and deadline tests use short real timeouts passed in as options.
- No test passes whatever the code does (team rule).

## Test data

- Two organisations (`acme`, `globex`) from the existing test seed, each with an Admin, a Contributor and a Reader.
- `AI_KEY_ENCRYPTION_KEYS` for tests is generated per run (`1:<random>`), never committed.
- Each test file creates and removes its own model settings inside its organisation.
