# Unit Test Instructions — U7 notifications and freshness

## Framework and configuration

- Vitest with V8 coverage, root `vitest.config.ts` (U1): projects `db`, `api`, `worker`, `scripts` (node) and `web` (jsdom). U7 adds no runner configuration.
- Integration tests use a real PostgreSQL 16 from `@testcontainers/postgresql` (`test/postgres.ts`). Docker must be running. The database is never mocked.
- Email goes to Mailpit in the worker test, as in U2's email tests; no real mail provider.
- Prerequisites: Node.js (`.nvmrc`), `npm ci` at the repository root, Docker running.

## Running this unit's tests

Every U7 test file is named `*.u7.test.ts`. From the repository root:

```bash
npx vitest run --coverage.enabled=false u7.test
```

Its exit code is the test result. It runs from Step 2 of the plan, before the first Red step.

The end-to-end check (`e2e/w-freshness.u7.test.ts`) runs with the recorded Construction Verification Command, which runs every file in `e2e/`.

## Expected coverage targets

- The project floor is 80% line coverage, overall and in `api` (team Testing Contract). Build and Test measures it on the full suite; the command above does not judge it, and the threshold is never lowered.
- Test volume (Standard strategy): five to eight tests per component (schema, the two repositories, Notify, email message, daily check, start timer, confirmations, stale-and-due list, gauge and alert, the two route sets), plus the isolation tests. About 85 tests.

## Mocking and stubbing

- Database: never mocked; U3's real reader and writer run against seeded items, owners and groups.
- Time: the daily check takes its run time and deadline, and the start timer its clock, as injected options, so tests cover 06:00, 7-day repeats and the 50-second bound without waiting.
- Job queue: the real C3 queue on the test database; tests read the queued jobs from it rather than replacing it.
- Logs: captured from the Fastify logger in the tests that check NFR6.1.
- No test passes whatever the code does (team rule).

## Test data

- Two organisations (`acme`, `globex`) from the existing test seed, each with an Admin, an Approver, a Contributor, a Reader and a service account.
- Each test file creates its own items, owners and groups through U3's fixtures (`api/test/kg-fixture.ts`) and sets `last_reviewed_at` to make items stale, due soon or fresh.
- Notifications, preferences, reminder rows and run rows are created by the code under test or per test; none are seeded.
