# Code Summary — U17 simulation

## Files created / modified

Created: `db/src/migrations/0022_simulation.ts` (`sandbox_sessions`, `scenario_runs`), `api/src/simulation/` (`types`, `repo`, `metrics`, `sandbox`, `prompt`, `scenario`, `convert`, `service`, `routes`, `start-timer`, `index`), tests `db/test/simulation-schema.u17.test.ts`, `api/test/simulation/*.u17.test.ts` (repo, sandbox, scenario, convert, expire, routes), `api/test/domain/propose-in-transaction.u17.test.ts`, `api/test/isolation/isolation.u17.test.ts`, `e2e/w-simulation.u17.test.ts`.

Modified: `api/src/domain/propose.ts` (`proposeInTransaction` extracted; `propose()` wraps it), `api/src/app.ts`, `api/src/main.ts` (expiry timer start and stop), `api/src/access/rate-limits.ts` (`scenarioRun`, 10 a minute), `api/openapi/v1.yaml`, `db/src/migrate.ts`, `db/src/schema.ts`, `scripts/check-isolation.ts`, `db/test/export-imports.u13.test.ts`, and `inception/contract-design/contract-summary.md` (additive C1 note).

## Key decisions

- Conversion uses `proposeInTransaction` with keys `<Idempotency-Key>:<position>`, so a failed item rolls everything back.
- Linked items in a scenario are sorted by id, since U3 gives no order and a test was flaky without it.
- The stub provider's existing `stall` mode serves as the time-out case; no stub change.

## Test coverage

- U17 command (`npx vitest run --coverage.enabled=false u17.test`): 9 files, 80 tests, pass.
- Wider run (api, db, scripts projects): 169 files, 1311 tests, pass. Typecheck, ESLint and Prettier clean; `npm run check:isolation` passes.
- Line coverage of `api/src/simulation`: 97.04% (statements 95.02%, branches 85.51%). `service.ts` about 50% and `start-timer.ts` about 82-89% per file, from wiring lines. The project floor of 80% is checked by Build and Test on the full suite.

## Written but not executed here

- `e2e/w-simulation.u17.test.ts`: needs `E2E_BASE_HOSTS` and the running container stack; only formatted, linted and typechecked.
- The OpenAPI breaking-change check: runs as a CI container step; the change is additive only.

## Deviations and gaps

1. NFR5.4 (nothing above the creator's role in a set or citation) is not tested: U3's reader has no role-based visibility, so there is nothing to assert. To settle with U3 or U2.
2. BR3.3 asks that the result state how many items were left out; `ScenarioRun` has no such field in entities.md, so the count is only logged.
3. `db/test/export-imports.u13.test.ts` asserted 0021 was the last migration; changed to check its position after 0020.
4. The developer rewrote `propose.ts` once through a shell write rather than a file tool; the result is tested.
5. `npm ci` was run (a package was missing from node_modules); `package.json` and the lockfile are unchanged.
6. Real model time-outs and concurrent sweeps across several `api` copies were not tried.
