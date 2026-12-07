# Unit Test Instructions — U10 Google Workspace connector

## Framework and setup

- TypeScript: Vitest (existing `vitest.config.ts`). Connector tests need no database or Docker: they run against an in-memory fake Google (`connectors/test/google/fake-google.ts`) behind the call context's `fetch`. The BR5.7 tests in `api/test/ingestion/` and `worker/test/ingestion/` use U8's existing fixtures (PostgreSQL through testcontainers), so Docker must be running for those.
- Test files: `*.u10.test.ts` under `connectors/test/google/`, `api/test/ingestion/` and `worker/test/ingestion/`.

## How to run this unit's tests

Run each command from the workspace root, as written.

1. All U10 tests:

   ```bash
   npx vitest run --coverage.enabled=false u10.test
   ```

2. The connector tests only (no Docker needed):

   ```bash
   npx vitest run --coverage.enabled=false connectors/test/google
   ```

3. U8's existing connector and push tests stay green after the BR5.7 change:

   ```bash
   npx vitest run --coverage.enabled=false connectors/test/check.u8.test.ts api/test/ingestion worker/test/ingestion
   ```

4. Connector contract documentation is up to date:

   ```bash
   npm run check:connector-docs
   ```

The first command is runnable before the first Red step (Step 2 records it with no U10 tests yet).

## Expected coverage targets

- The team's floor is 80% line coverage (Testing Contract). Step 2 adds an 80% line threshold for `connectors/src/**` in `vitest.config.ts`, beside the existing project thresholds; Build and Test checks the floors on the full suite of the assembled project, so the commands above run with coverage off. The thresholds are never lowered to make a run pass.
- Standard strategy: 5 to 8 tests per component as a minimum; the plan has about 95 tests across 13 components.

## Mocking and stubbing

- Google: only the fake in `fake-google.ts`, answering through the `ctx.fetch` passed to each operation. It is shaped from Google's published API references, records each request, and scripts errors (401, 403 with a reason, 404, 429 with `Retry-After`, 500), pagination and delays. Never call a real Google endpoint.
- `globalThis.fetch` is replaced by a stub that throws in the guard tests, to prove no call bypasses `ctx.fetch`.
- Time: a fake clock injected into the call context for the 45-second and 25-second stops and token expiry; never sleep.
- Keys: a fresh RSA key pair from `generateKeyPairSync` at test start, wrapped in a made-up service-account JSON; tokens are verified with its public key.
- U8 (BR5.7): the `test-fixture` connector with a scripted `renew`, and U8's real `api` test server and database, as U8's own tests do.

## Test data

- Made-up Workspace `example-one.test` with a second domain `other.example` for outsiders; people, groups, folders, shared drives, Docs, Sheets, Slides, text files and transcripts are all invented in code. No real organisation content and no secrets are committed (project rule).
- Planted markers `U10-MARKER-DO-NOT-LEAK` in file names, titles, cells and transcript text, and `U10-KEY-MARKER` in the test key, for the leak tests.
- Large fixtures (26 MB stream, 5,000,001-character Sheet, 2,001 folders) are generated in memory by the test, never stored.
