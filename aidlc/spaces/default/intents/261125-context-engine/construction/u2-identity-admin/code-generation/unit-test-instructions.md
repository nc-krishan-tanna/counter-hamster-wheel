# Unit Test Instructions — U2 identity, admin and organisations

## Framework and configuration

- Vitest with V8 coverage, configured in the root `vitest.config.ts` (U1): projects `db`, `api`, `worker`, `scripts` (node) and `web` (jsdom).
- Integration tests use a real PostgreSQL 16 from `@testcontainers/postgresql` (`test/postgres.ts`), now with the `ce_system` role too. Docker must be running. The database is never mocked: grants, row-level security, the Tenancy functions and the insert-only trigger are what the tests prove.
- Prerequisites: Node.js LTS (`.nvmrc`), `npm ci` at the repository root, Docker running.

## Running this unit's tests

Every U2 test file is named `*.u2.test.ts`. Run from the repository root:

```bash
npx vitest run --coverage.enabled=false u2.test
```

This runs U2's tests only, with no coverage threshold, so its exit code is the test result. It works from Step 2 of the plan (the runner smoke test), before the first Red step.

The W8 end-to-end check needs the containers running (with Mailpit, `--profile dev`) and is a separate command:

```bash
docker compose --profile dev up -d --wait && docker compose cp web:/data/caddy/pki/authorities/local/root.crt node_modules/.cache/caddy-root.crt && set -a && . ./.env && set +a && E2E_BASE_HOSTS=acme.localhost,globex.localhost E2E_CA_FILE=node_modules/.cache/caddy-root.crt E2E_MAILPIT_URL=http://localhost:8025 npx vitest run --coverage.enabled=false e2e/w8.u2.test.ts
```

## Expected coverage targets

- The project floor is 80% line coverage, overall and in each of `api`, `worker` and `web` (team Testing Contract; `coverage.thresholds` in `vitest.config.ts`). Build and Test measures it on the full suite of the assembled project; the unit command above does not judge it. The threshold is never lowered to make a run pass.
- Test volume (Standard strategy): five to eight tests per component, plus one isolation test per new route and job type (NFR14.3). About 120 tests.

## Mocking and stubbing

- Database: never mocked.
- Google and Microsoft: a local OAuth stub server started by the test (no real accounts); it returns a verified or unverified email as each test needs.
- Mail: the `Mailer` interface with an in-memory fake in unit and integration tests; Mailpit in the W8 end-to-end check. No test calls Resend.
- Time: `vi.useFakeTimers()` for invitation expiry (7 days), lockouts (15 minutes), sessions (7 days, 8 hours for operators), support sessions (1 hour) and chat link refresh (24 hours). The refusal-timing test uses real time.
- No test passes whatever the code does (team rule): every test asserts an observable result.

## Test data

- Each integration test file seeds its own two organisations (`acme`, `globex`) with passwords, tokens and authenticator secrets generated in the test; nothing real is stored.
- New `.env.example` entries have no values; CI generates test values per run.
