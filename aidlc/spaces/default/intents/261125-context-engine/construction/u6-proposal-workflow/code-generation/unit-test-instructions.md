# Unit Test Instructions — U6 proposal workflow

## Framework and configuration

- Vitest with V8 coverage, root `vitest.config.ts` (U1): projects `db`, `api`, `worker`, `scripts` (node) and `web` (jsdom). U6 adds no runner configuration.
- Integration tests use a real PostgreSQL 16 from `@testcontainers/postgresql` (`test/postgres.ts`). Docker must be running. The database is never mocked.
- The AI model is never called. U4's `test/stub-model-provider.ts` is reused in its honest and scripted modes (scripted: unavailable, invalid output, a slow reply).
- Prerequisites: Node.js (`.nvmrc`), `npm ci` at the repository root, Docker running (on this machine `export PATH="$HOME/.docker/bin:$PATH"` first).

## Running this unit's tests

Every U6 test file is named `*.u6.test.ts`. From the repository root:

```bash
npx vitest run --coverage.enabled=false u6.test
```

Its exit code is the test result. It runs from Step 2 of the plan, before the first Red step.

The existing proposal and U3 tests must stay green after the changes to `propose.ts`, `decide.ts`, `writer.ts` and `deactivation.ts`; they are run with:

```bash
npx vitest run --coverage.enabled=false api/test/domain api/test/knowledge-graph api/test/repo
```

The end-to-end check (`e2e/w-proposal-workflow.u6.test.ts`) runs with the recorded Construction Verification Command, which runs every file in `e2e/`.

## Expected coverage targets

- The project floor is 80% line coverage, overall and in `api` (team Testing Contract). Build and Test measures it on the full suite; the commands above do not judge it, and the threshold is never lowered.
- Test volume (Standard strategy): five to eight tests per component (schema, migration, repository, parties, raise, decide, resubmit, override, withdraw, job, supports, drafts, gaps, reroute, routes), plus one isolation test per new route and table and a concurrency suite. About 110 tests.

## Mocking and stubbing

- Database: never mocked; U3's real reader and writer and the real proposal path run against seeded items and links.
- AI model: U4's stub provider only, in honest mode or scripted mode. No real provider and no real key.
- Time: the deferred retries and any waiting-time reads use an injected clock.
- No test passes whatever the code does (team rule).

## Test data

- Two organisations (`acme`, `globex`) from the existing test seed, each with an Admin, an Approver, a Contributor and a Reader, plus an owner group and a service account.
- Each test file builds its own items, links, owners and contexts through U3's writer: an item with two owners, an item owned by a group, an ownerless item under a context with owners, a context with each of the three approval rules.
- Proposals, drafts, gap requests and supports are created per test; none are seeded except by the migration test, which seeds open, approved and rejected proposals at migration 0022.
