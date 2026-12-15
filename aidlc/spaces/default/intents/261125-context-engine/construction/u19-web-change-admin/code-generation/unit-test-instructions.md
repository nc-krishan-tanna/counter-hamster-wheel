# Unit Test Instructions: U19 u19-web-change-admin

## Framework

- Vitest (root `vitest.config.ts`), already in the repository:
  - `db`, `api` and `scripts` projects: node environment, with one PostgreSQL test container per run (`test/postgres.ts`).
  - `web` project: jsdom, Testing Library, setup file `web/test/setup.ts`.
- Accessibility: `axe-core` through `expectNoAxeViolations(container)` in `web/test/setup.ts`. Every screen test calls it on each state it renders (NFR7.2).
- Docker must be running for the database tests: `export PATH="$HOME/.docker/bin:$PATH"`.

## Run this unit's tests

Every U19 test file is named `*.u19.test.ts` or `*.u19.test.tsx`, so this command runs only U19's tests:

```bash
export PATH="$HOME/.docker/bin:$PATH" && npx vitest run --coverage.enabled=false u19.test
```

It runs before the first test-first cycle: with no U19 files it reports that no test files were found. One area at a time, for example:

```bash
npx vitest run --coverage.enabled=false web/test/screens/reviews.u19.test.tsx
```

The end-to-end file needs the running stack and is run only by its own command: `E2E_BASE_HOSTS=... npx vitest run --coverage.enabled=false e2e/w-web-change-admin.u19.test.ts` (the CI Compose job sets the variable).

## Expected coverage targets

- Project floor: at least 80% line coverage (team Testing Posture, NFR11.2). Build and Test checks it on the full suite. A unit-scoped run does not judge it, and the threshold is not changed to make a run pass.
- U19's own targets: every new route has its role, validation and isolation tests. Every screen state named in `functional-design/functional-spec.md` has a test and an axe check.

## Mocking and stubbing

- Screens: stub `fetch` with U1's `web/test/fetch-stub.ts`, extended for `PUT`, `PATCH`, `DELETE`, ETags and problem answers. The authentication library's client is stubbed as U1's tests do. No real network.
- API: real database through the test container. The object store is stubbed at the storage interface U8 already uses in its tests. pg-boss dead letters are created through U1's `JobQueue` in the test database.
- Time: Vitest fake timers for the debounces (2 s draft save, 3 s preview, 300 ms address check) and polling (5 s).

## Test data

- Organisations, people and roles are seeded through the existing seed helpers (`db/src/seed.ts`), each test in its own organisation so tests do not share rows.
- Hostile and real SVG fixtures live in `api/test/web-admin/fixtures/svg/`. They are small hand-written files; no organisation content and no real logos.
- No secrets in fixtures: AI keys and connection credentials in tests are obvious placeholders.
