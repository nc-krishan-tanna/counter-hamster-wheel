# Unit Test Instructions — U17 simulation

## Framework and configuration

- Vitest with V8 coverage, root `vitest.config.ts` (U1): projects `db`, `api`, `worker`, `scripts` (node) and `web` (jsdom). U17 adds no runner configuration.
- Integration tests use a real PostgreSQL 16 from `@testcontainers/postgresql` (`test/postgres.ts`). Docker must be running. The database is never mocked.
- The AI model is never called. U4's `test/stub-model-provider.ts` is reused in its honest and scripted modes, with a "time out" reply added in plan Step 2 if it has none.
- Prerequisites: Node.js (`.nvmrc`), `npm ci` at the repository root, Docker running.

## Running this unit's tests

Every U17 test file is named `*.u17.test.ts`. From the repository root:

```bash
npx vitest run --coverage.enabled=false u17.test
```

Its exit code is the test result. It runs from Step 2 of the plan, before the first Red step.

The end-to-end check (`e2e/w-simulation.u17.test.ts`) runs with the recorded Construction Verification Command, which runs every file in `e2e/`.

The proposal path's existing tests must stay green after the split in plan Steps 3 to 5; they are run with:

```bash
npx vitest run --coverage.enabled=false api/test/domain
```

## Expected coverage targets

- The project floor is 80% line coverage, overall and in `api` (team Testing Contract). Build and Test measures it on the full suite; the commands above do not judge it, and the threshold is never lowered.
- Test volume (Standard strategy): five to eight tests per component (schema, repository, sandbox, scenario, conversion, expiry, routes, the proposal-path split), plus one isolation test per new route and table. About 55 tests.

## Mocking and stubbing

- Database: never mocked; U3's real reader and the real proposal path run against seeded items and links.
- AI model: U4's stub provider only, in honest mode (builds a walkthrough from the prompt) or scripted mode (returns a fixed reply, used to imitate a model that obeys a hidden instruction, names an unsent item, returns invalid output or times out). No real provider and no real key.
- Time: sandbox expiry and the sweep read an injected clock, so tests move 24 hours on without waiting.
- No test passes whatever the code does (team rule).

## Test data

- Two organisations (`acme`, `globex`) from the existing test seed, each with an Admin, an Approver, a Contributor and a Reader.
- Each test file creates its own items and links inside its organisation through U3's writer: a process linked to two rules and a system, a rule changed in the sandbox, an item the sandbox archives, a created item, items whose content carries the hidden instructions.
- Sandboxes and scenario runs are created per test and removed after; none are seeded.
