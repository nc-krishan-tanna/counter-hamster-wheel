# Unit Test Instructions — U3 knowledge graph

## Framework and configuration

- Vitest with V8 coverage, root `vitest.config.ts` (U1): projects `db`, `api`, `worker`, `scripts` (node) and `web` (jsdom).
- Integration tests use a real PostgreSQL 16 from `@testcontainers/postgresql` (`test/postgres.ts`). Docker must be running. The database is never mocked.
- Prerequisites: Node.js LTS (`.nvmrc`), `npm ci` at the repository root, Docker running.

## Running this unit's tests

Every U3 test file is named `*.u3.test.ts`. From the repository root:

```bash
npx vitest run --coverage.enabled=false u3.test
```

Its exit code is the test result. It works from Step 2 of the plan, before the first Red step.

The load test (only needed when a trigger path in `test/load/u3-paths.txt` changes) is a separate command:

```bash
npx vitest run --coverage.enabled=false test/load/u3.load.ts
```

The W9 end-to-end check runs with the recorded Construction Verification Command, which runs every file in `e2e/`.

## Expected coverage targets

- The project floor is 80% line coverage, overall and in `api`, `worker` and `web` (team Testing Contract). Build and Test measures it on the full suite; the unit command above does not judge it, and the threshold is never lowered.
- Test volume (Standard strategy): five to eight tests per component, plus one isolation test per new route and the deactivation handler. About 110 tests.

## Mocking and stubbing

- Database: never mocked.
- U7's `Notify`: U2's placeholder, with a spy in tests that check the unowned notice is sent once.
- Time: `vi.useFakeTimers()` for stale checks and temporary contexts; point-in-time reads use explicit timestamps.
- No test passes whatever the code does (team rule).

## Test data

- Each integration test file seeds its own two organisations with generated data; the load test seeds its own organisation at the agreed size.
