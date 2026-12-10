# Unit Test Instructions — U13 ChatGPT projects connector

## Framework and setup

- **TypeScript: Vitest** (the existing `vitest.config.ts`).
  - Connector tests need no database or Docker. They read synthetic zips built in memory by `connectors/test/chatgpt/zip-writer.ts` and `export-fixtures.ts`, through a fake `read(offset, length)`.
- **The U8 changes** (migration `0021`, the export repository, routes, sync runs, scheduler, clean-up and the worker handler) are tested in `db/test/`, `api/test/ingestion/` and `worker/test/ingestion/`.
  - They use U8's existing fixtures, which start PostgreSQL through testcontainers, so Docker must be running.
  - In this agent's shell, Docker needs `~/.docker/bin` on `PATH`.
- **Test files:** `*.u13.test.ts` under `connectors/test/chatgpt/`, `api/test/ingestion/`, `worker/test/ingestion/` and `db/test/`. The memory test is `test/load/u13.load.ts`.

## How to run this unit's tests

Run each command from the workspace root, as written.

1. All U13 tests:

   ```bash
   npx vitest run --coverage.enabled=false u13.test
   ```

2. The connector tests only (no Docker needed):

   ```bash
   npx vitest run --coverage.enabled=false connectors/test/chatgpt
   ```

3. Check that the existing connector, contract, ingestion, scheduler, upload, push and schema tests still pass after the U8 changes:

   ```bash
   npx vitest run --coverage.enabled=false connectors/test/check.u8.test.ts connectors/test/registry.u8.test.ts connectors/test/contract.u11.test.ts connectors/test/contract.u12.test.ts api/test/ingestion worker/test/ingestion db/test/ingestion-schema.u8.test.ts
   ```

4. Check that the connector contract documentation is up to date, and that every organisation table has its isolation test:

   ```bash
   npm run check:connector-docs
   ```

   ```bash
   npm run check:isolation
   ```

5. The memory and time test. It takes up to about 40 minutes, so it runs in its own CI job, `load-u13`:

   ```bash
   npx vitest run --coverage.enabled=false test/load/u13.load.ts
   ```

The first command can run before the first Red step: Step 2 records it with no U13 tests yet.

## Expected coverage targets

- **Coverage floor.** The team's floor is 80% line coverage (Testing Contract).
  - `vitest.config.ts` already holds 80% line thresholds overall and for `connectors/src/**`, `api/src/**` and `worker/src/**`.
  - Build and Test checks them on the full suite of the assembled project, so the commands above run with coverage off.
  - The thresholds are never lowered to make a run pass.
- **The export thread.** Its logic lives in `runExport`, tested in-process, so coverage sees it. The thin `export-thread.ts` entry is covered by the one real-`Worker` test, and by `load-u13`.
- **Test count.** The Standard strategy asks for at least 5 to 8 tests per component. The plan has about 120 tests across 14 components:
  - in the connector: the day builder, reader, zip checks, conversation parser, `readExport`, manifest and registry, and guards;
  - in U8: the migration, export repository, `getRange`, routes, sync runs and scheduler, clean-up, and the worker handler and thread.
- **Memory and time targets** (`test/load/u13.load.ts`, NFR4.15):
  - an import alone stays within 256 MB over the start;
  - an import beside four syncs stays within `mem_limit − 576 MB` (448 MB at 1 GB);
  - a 200 MB export imports within 30 minutes.

## Mocking and stubbing

- **No network.** The connector makes no network call. Guard tests replace `globalThis.fetch` with a stub that throws, and pass a `ctx.fetch` that records nothing. Never call OpenAI.
- **The object store.**
  - The connector and handler tests use an in-memory store fake with `getRange`, which counts the reads it serves.
  - The `getRange` test itself uses U8's existing object-store test setup.
- **The api from the worker.** The handler tests use a fake api client for start, renew, page, status and finish calls, scripted with `busy`, `409` and failures. `export-flow.u13.test.ts` uses the real api test server.
- **Time.**
  - Fake timers drive the 2-minute renewal, the 10-minute watchdog, the 2-hour stale limit and the 7-day choosing window.
  - Never sleep.
- **Memory.**
  - The out-of-memory test starts a thread with a tiny `resourceLimits` heap.
  - The "never held" checks read the largest buffer U13 kept, through a test hook. They do not measure process memory.

## Test data

- **Made-up content only.** Conversations, titles, projects (`g-p-` ids) and people are invented in code.
  - No real export, no real organisation content and no secrets are committed (project rule).
  - The local check of a real export's layout in Step 1 reads the file in place and commits nothing from it.
- **Leak-test markers.**
  - `U13-MARKER-DO-NOT-LEAK` is planted in titles and message text.
  - `U13-PATH-MARKER` is planted in entry names.
- **Large fixtures are generated, never stored.**
  - Examples: 100,001 entries, a 17 MB central directory, 1,001 shards, 2 GB inflated across shards, a single 200 MB string, a 200 MB export of 20,000 conversations.
  - They are generated by the test, as streams where large, either in memory or in a temporary folder the test creates and removes.
