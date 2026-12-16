# Unit Test Instructions — U9 extraction

## Framework

Vitest (workspace configuration already in the repository). Database tests use the existing testcontainers PostgreSQL helper (`test/postgres.ts`); object-store tests use `test/garage.ts`. Docker must be on PATH (`export PATH="$HOME/.docker/bin:$PATH"`). No new test configuration file is needed.

## Run this Unit's tests

```bash
export PATH="$HOME/.docker/bin:$PATH" && npx vitest run --coverage.enabled=false u9.test
```

This selects only files named `*.u9.test.ts` or `*.u9.test.tsx` in `db/test/`, `api/test/`, `worker/test/` and `web/test/`. It runs before the first Red step (no U9 tests yet) and after every step.

The end-to-end file `e2e/w-extraction.u9.test.ts` needs the running stack and runs in CI (step 9 of `ci.yml`); locally:

```bash
export PATH="$HOME/.docker/bin:$PATH" && docker compose up -d --build --wait && npx vitest run --coverage.enabled=false e2e/w-extraction.u9.test.ts
```

## Expected coverage

The project floor is 80% line coverage, measured by Build and Test on the full suite; the Unit command above runs with coverage off so it does not judge that floor. New U9 source (`api/src/extraction/`, `worker/src/extraction/`) is expected above 85% lines on its own tests.

## Volume (Standard strategy)

Five to eight tests per component: schema, upgrade, repository, rules, services, handler, routes, alerts, screens; plus the isolation, hostile-passage and log-scan tests. About 110 in total.

## Mocking and stubbing

- AI model: `test/stub-model-provider.ts` in scripted mode, one script per test for `extract` (statements, then match) and `search-terms`; fault modes for timeout, invalid output and rate limit. No real provider is ever called.
- Worker to api: the handler tests use a fake of the internal routes built on Fastify `inject` against the real `api` routes where the test is an integration test, and a hand-written fake where it is a unit test of retry and defer behaviour.
- Time: Vitest fake timers for the renew timer, the 4-minute yield and defer delays; database time (`now()`) is never faked, so lease tests move `locked_until` directly.
- U6 and U3 are used for real, not mocked.

## Test data

Each test creates its own organisations, users and source documents through the existing fixtures (`test/fixtures.ts`) and its own random marker strings for the log scans. No shared state between files; each database test file gets a fresh schema from the container helper.
