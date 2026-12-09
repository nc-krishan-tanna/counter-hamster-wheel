# Unit Test Instructions — U11 Microsoft 365 connector

## Framework and setup

- TypeScript: Vitest (existing `vitest.config.ts`). Connector tests need no database or Docker: they run against an in-memory fake Microsoft (`connectors/test/microsoft/fake-microsoft.ts`) behind the call context's `fetch`, answering both the token endpoint and Graph.
- The U8 changes (pending push tokens, raw-only documents, migration `0019`) are tested in `api/test/ingestion/`, `worker/test/ingestion/` and `db/test/` with U8's existing fixtures (PostgreSQL through testcontainers), so Docker must be running for those. In this agent's shell Docker needs `~/.docker/bin` on `PATH`.
- Test files: `*.u11.test.ts` under `connectors/test/microsoft/`, `api/test/ingestion/`, `worker/test/ingestion/` and `db/test/`.

## How to run this unit's tests

Run each command from the workspace root, as written.

1. All U11 tests:

   ```bash
   npx vitest run --coverage.enabled=false u11.test
   ```

2. The connector tests only (no Docker needed):

   ```bash
   npx vitest run --coverage.enabled=false connectors/test/microsoft
   ```

3. U8's and U10's existing connector, push, sync, upload and schema tests stay green after the U8 changes:

   ```bash
   npx vitest run --coverage.enabled=false connectors/test/check.u8.test.ts connectors/test/registry.u8.test.ts connectors/test/google api/test/ingestion worker/test/ingestion db/test/ingestion-schema.u8.test.ts
   ```

4. Connector contract documentation is up to date:

   ```bash
   npm run check:connector-docs
   ```

The first command is runnable before the first Red step (Step 2 records it with no U11 tests yet).

## Expected coverage targets

- The team's floor is 80% line coverage (Testing Contract). `vitest.config.ts` already holds 80% line thresholds overall and for `connectors/src/**`, `api/src/**` and `worker/src/**`; Build and Test checks them on the full suite of the assembled project, so the commands above run with coverage off. The thresholds are never lowered to make a run pass.
- Standard strategy: 5 to 8 tests per component as a minimum; the plan has about 130 tests across 16 components (the connector's 13, plus pending push tokens, raw-only documents and the migration in U8).

## Mocking and stubbing

- Microsoft: only the fake in `fake-microsoft.ts`, answering through the `ctx.fetch` passed to each operation (MSAL's network adapter included). It is shaped from Microsoft's published Graph and identity platform references, records each request, and scripts errors (401, 403 with and without the permission in the token, 404, 429 and 503 with `Retry-After`, 500), AADSTS token errors, `@odata.nextLink` and `@odata.deltaLink` paging, a `nextLink` to another host, and delays. Never call a real Microsoft endpoint.
- Tokens: the fake issues unsigned test tokens (`header.payload.signature` with base64url JSON) carrying made-up `tid` and a scripted `roles` list; U11 only decodes them, never verifies them.
- `globalThis.fetch` is replaced by a stub that throws in the guard tests, to prove no call bypasses `ctx.fetch`.
- Time: a fake clock injected into the call context for the 45-second, 25-second and 20-second stops and token expiry; never sleep.
- Secrets: a client secret generated at test start with `randomBytes`; nothing secret is committed.
- U8: the `test-fixture` connector with scripted `subscribe`, `verifyPush` and raw-only `fetchDocument` answers, U8's real `api` test server and database, and a fake `ce-extract` script (as U8's upload tests already use) for the raw-only extraction.

## Test data

- Made-up tenant `contoso-test` ids (fixed GUIDs generated for the tests), people, groups, sites, libraries, folders, teams, channels, group chats, messages and transcripts, all invented in code. No real organisation content and no secrets are committed (project rule).
- Planted markers `U11-MARKER-DO-NOT-LEAK` in file names, message bodies, chat topics and meeting subjects, and `U11-SECRET-MARKER` in the test secret, for the leak tests.
- Large fixtures (26 MB stream, 5,000,001-character thread, 2,001 sites, 200 busy conversations) are generated in memory by the test, never stored.
