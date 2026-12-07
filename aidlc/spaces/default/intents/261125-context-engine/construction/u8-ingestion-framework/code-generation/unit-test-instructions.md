# Unit Test Instructions — U8 ingestion framework

## Framework and setup

- TypeScript: Vitest (existing `vitest.config.ts`), PostgreSQL through testcontainers (existing fixtures `api/test/kg-fixture.ts`, `api/test/u2-fixture.ts`), and a Garage testcontainer (`dxflrs/garage:v2.1.0`) started by `api/test/ingestion/fixture.ts` with a bucket and access key. Docker must be running. No other manual setup.
- Rust: `cargo test` for the `ce-extract` crate in `extract/`, toolchain pinned in `rust-toolchain.toml`.
- Test files: `*.u8.test.ts` under `db/test/`, `api/test/`, `worker/test/`, `connectors/test/` and `e2e/`; Rust tests in `extract/tests/` and `extract/src/` unit modules. Fixtures in `test/fixtures/u8/`.

## How to run this unit's tests

Run each command from the workspace root, as written.

1. TypeScript unit and integration tests for U8 only:

   ```bash
   npx vitest run --coverage.enabled=false u8.test
   ```

2. Rust tests for the extraction tool only:

   ```bash
   cargo test -p ce-extract
   ```

3. Rust coverage for the extraction tool (its own floor; may exit non-zero on the threshold alone):

   ```bash
   cargo llvm-cov -p ce-extract --fail-under-lines 80
   ```

4. Rust lint, format and dependency checks for the extraction tool:

   ```bash
   cargo fmt -p ce-extract --check
   ```

   ```bash
   cargo clippy -p ce-extract -- -D warnings
   ```

   ```bash
   cargo deny --manifest-path extract/Cargo.toml check
   ```

5. Connector contract documentation is up to date:

   ```bash
   npm run check:connector-docs
   ```

6. End-to-end check for U8 (needs the Compose stack up, as the existing end-to-end job does):

   ```bash
   npx vitest run --coverage.enabled=false e2e/w-ingestion.u8.test.ts
   ```

The first command is runnable before the first Red step (Step 2 records it with no U8 tests yet); the Rust commands are runnable once Step 1 creates the empty crate.

## Expected coverage targets

- The team's floor is 80% line coverage for TypeScript and for Rust (Testing Contract). For TypeScript the floor is set for the whole project in `vitest.config.ts`, so Build and Test checks it on the full suite of the assembled project; command 1 runs with coverage off for that reason, and the threshold is never changed to make a Unit run pass.
- `ce-extract` has its own 80% line floor, checked by command 3, which is a command of its own so its threshold exit stops no later step.
- Standard strategy: 5 to 8 tests per component as a minimum; U8's plan has about 150 TypeScript tests across its components and about 25 Rust tests.

## Mocking and stubbing

- Connectors: use the `test-fixture` connector from `@ce/connectors` (scripted pages, documents, errors, hangs and push verification). It is registered only when the test flag is set. Never call real Google, Microsoft or Slack APIs.
- Object store: the real Garage testcontainer, not a mock; a store-down case stops the container or points the client at a closed port.
- Worker to `api`: the worker's internal-route client talks to a real `api` test server built with `buildApp` on the same database; no mocked HTTP.
- Notifications: the real U7 Notify; assertions read the `notifications` table.
- Time: inject the clock into the scheduler, health and breaker; never sleep. The 60-second extraction kill and the 9-minute listener stretch are injected as short values in tests.
- `ce-extract` from TypeScript tests: the real binary built by `cargo build -p ce-extract`, or a stub script for the kill and empty-environment checks.

## Test data

- Two seeded organisations (existing `db/test/u2-data.ts`), an Admin, an Approver, a Contributor and a Reader in each.
- Fixture files in `test/fixtures/u8/` contain no real organisation content (project rule): generated text only.
- A planted marker string (`U8-MARKER-DO-NOT-LOG`) inside fixture documents for the log test.
- Each test cleans its own bucket prefix and rows; tests never depend on order.
