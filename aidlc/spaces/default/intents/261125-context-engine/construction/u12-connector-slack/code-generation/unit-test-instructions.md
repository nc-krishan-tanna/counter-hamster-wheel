# Unit Test Instructions — U12 Slack connector

## Framework and setup

- TypeScript: Vitest (existing `vitest.config.ts`). Connector tests need no database or Docker: they run against an in-memory fake Slack (`connectors/test/slack/fake-slack.ts`) behind the call context's `fetch`.
- The U8 changes (migration `0020`, pending push changes, the push limit, the sync run, alerts) are tested in `api/test/`, `worker/test/ingestion/` and `db/test/` with U8's existing fixtures (PostgreSQL through testcontainers), so Docker must be running for those. In this agent's shell Docker needs `~/.docker/bin` on `PATH`.
- Test files: `*.u12.test.ts` under `connectors/test/slack/`, `connectors/test/`, `api/test/`, `api/test/ingestion/`, `worker/test/ingestion/` and `db/test/`.

## How to run this unit's tests

Run each command from the workspace root, as written.

1. All U12 tests:

   ```bash
   npx vitest run --coverage.enabled=false u12.test
   ```

2. The connector tests only (no Docker needed):

   ```bash
   npx vitest run --coverage.enabled=false connectors/test/slack
   ```

3. U8's, U10's and U11's existing connector, push, sync, alert and schema tests stay green after the U8 changes:

   ```bash
   npx vitest run --coverage.enabled=false connectors/test/check.u8.test.ts connectors/test/registry.u8.test.ts connectors/test/contract.u11.test.ts connectors/test/google connectors/test/microsoft api/test/ingestion api/test/alerts.u8.test.ts worker/test/ingestion db/test/ingestion-schema.u8.test.ts db/test/push-pending.u11.test.ts
   ```

4. Connector contract documentation is up to date, and every organisation table has its isolation test:

   ```bash
   npm run check:connector-docs
   ```

   ```bash
   npm run check:isolation
   ```

The first command is runnable before the first Red step (Step 2 records it with no U12 tests yet).

## Expected coverage targets

- The team's floor is 80% line coverage (Testing Contract). `vitest.config.ts` already holds 80% line thresholds overall and for `connectors/src/**`, `api/src/**` and `worker/src/**`; Build and Test checks them on the full suite of the assembled project, so the commands above run with coverage off. The thresholds are never lowered to make a run pass.
- Standard strategy: 5 to 8 tests per component as a minimum; the plan has about 110 tests across 15 components (the connector's 12, plus the pending store, the intake and sync-run changes, and alerts in U8).

## Mocking and stubbing

- Slack: only the fake in `fake-slack.ts`, answering through the `ctx.fetch` passed to each operation. It is shaped from Slack's published Web API reference, records each request, sets `x-oauth-scopes`, pages through `next_cursor`, and scripts errors (`invalid_auth`, `token_revoked`, `missing_scope` with `needed`, `not_in_channel`, `channel_not_found`, `is_archived`, `thread_not_found`, HTTP 429 with `Retry-After`, HTTP 500) and delays. Never call a real Slack endpoint.
- Events: bodies built in the test and signed with `signEvent` using a secret generated at test start; timestamps under Vitest's fake timers.
- `globalThis.fetch` is replaced by a stub that throws in the guard tests, to prove no call bypasses `ctx.fetch`.
- Time: a fake clock injected into the call context for the 45-second and 25-second stops; fake timers for event age; never sleep.
- U8: the `test-fixture` connector with scripted `pushSetup`, `verifyPush` `changes` and `fetchDocument` answers, and U8's real `api` test server and database.

## Test data

- Made-up workspace `T0TESTWS1`, channels, people, bots, threads and file names, all invented in code. No real organisation content and no secrets are committed (project rule).
- Planted markers `U12-MARKER-DO-NOT-LEAK` in channel names, message text, file names and user names, and `U12-SECRET-MARKER` in the test token and secret, for the leak tests.
- Large fixtures (2,001 channels, a 5,000,001-character thread, 1,001 pending changes, 601 events in a minute) are generated in memory by the test, never stored.
