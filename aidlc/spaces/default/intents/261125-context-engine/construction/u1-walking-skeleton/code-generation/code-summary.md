# Code Summary — U1 walking skeleton

Built from the approved `code-generation-plan.md` (19 steps), tests first (team Testing Contract: TDD). Application code is at the repository root; the full list of paths is in `source-manifest.json`.

## Files created or modified

| Area | Paths |
|---|---|
| Root configuration | `package.json` (npm workspaces `db`, `api`, `worker`, `web`, `e2e`), `package-lock.json`, `.nvmrc`, `tsconfig.base.json`, `tsconfig.json`, `.prettierrc`, `.prettierignore`, `eslint.config.js`, `vitest.config.ts`, `.env.example`; `.gitignore` gained `node_modules/`, `dist/`, `coverage/`, `.env` below the AI-DLC block |
| Database (`db/`) | `init/01-roles.sql`, `better-auth.config.ts`, `src/` (`config`, `schema`, `auth`, `grants`, `queues`, `seed`, `migrate`, migrations `0001_organisations` to `0004_row_level_security`), `Dockerfile` (the `migrate` image) |
| API (`api/`) | `openapi/v1.yaml`; `src/` app, config, auth, OpenAPI loader, health, metrics, access hooks (`access/organisation`, `principal`, `origin`, `hooks/access`), `db/pool` and `db/with-organisation`, repositories, `jobs/job-queue` (C3), domain (`propose`, `proposal-schema`, `decide`, `read`, `errors`, `etag`), `routes/v1`, `mcp/server`; `Dockerfile` |
| Worker (`worker/`) | `src/` (`config`, `main`, `runner`, `health`, `metrics`), `Dockerfile` |
| Web (`web/`) | `index.html`, `vite.config.ts`, `src/` (`main`, `App`, `api`, `problem-message`, pages `SignIn`, `ItemList`, `NewItem`, `ItemPage`, `Decide`), `Dockerfile` with targets `web` and `web-hosted` |
| Tests | 31 files, 202 tests: `db/test/`, `api/test/{repo,domain,http,mcp,isolation}/`, `worker/test/`, `scripts/test/`, `web/test/`; helpers `test/postgres.ts`, `test/fixtures.ts`; end-to-end `e2e/w7.u1.test.ts` |
| Run and deploy | `compose.yaml`, `compose.hosted.yaml`, `deploy/` (`Caddyfile`, `Caddyfile.hosted`, `caddy-routes.caddy`, `cloud-init.yaml`, `bootstrap-supabase.sql`, `README.md` runbook), `scripts/check-isolation.ts`, `.github/workflows/` (`ci`, `deploy`, `release`, `uptime`) |

## Key implementation decisions

- **Node.js 26 runs the TypeScript sources directly** (built-in type stripping): no compile step or `dist` for `api`, `worker` and `migrate`; `tsc --noEmit` type-checks; only `web` is built, with Vite.
- **TypeScript ~6.0.3**, because `typescript-eslint` supports below 6.1 only. **pg-boss 10.4.2.** **Better Auth 1.7**, whose API-key plugin is the separate package `@better-auth/api-key`.
- **Better Auth tables** were generated with the Better Auth CLI and committed verbatim as migration `0002`.
- **Public sign-up is closed in U1:** a user is created only while the seed sets its context (a `databaseHooks.user.create.before` guard), so organisation, role and status never come from a request. Agent keys use the plugin's own key hasher; its default rate limit is off.
- **Seeded Owners group ids are derived from the organisation address**, so the W7 script can name the group as owner without a group-listing route (none is in the plan); a value in an existing column, with a test.
- **`api/openapi/v1.yaml` is written in JSON form** (valid YAML 1.2), so no YAML parser is needed; Fastify route schemas are built from it, and a test checks served routes equal documented routes.
- **U1 shapes follow the functional design** (`entities.md`): proposal kinds `create | change | add-link | remove-link`, the seven item types, a single `baseVersionId`; `precondition-failed` (412) added to the C1 problem codes as an additive enum value.
- **MCP is stateless:** one server per request on the web-standard transport, so the logging and metrics hooks cover `/mcp`; auth failures are HTTP 401/404, tool problems `isError` with the C1 code.
- **No channel column on proposals:** the system source's channel comes from the origin (people use the web page, agents MCP); marked `shortcut:` in `api/src/domain/propose.ts`.
- **Coverage thresholds per package** (`api`, `worker`, `web` at 80% lines) on top of the global 80% floor.
- **Tools named for CI:** gitleaks (secret scan), oasdiff (OpenAPI breaking-change check), Cloudflare as the default DNS module for `web-hosted`.
- **Data model:** `item_versions.proposal_id` is unique (one version per proposal, a key the requested element needs); `proposals.item_id` has no foreign key because a create proposal reserves an id for an item not created yet (organisation scope comes from row-level security). No element outside the plan was added.
- **Packages added beyond the plan's list** because the named libraries need them: `@better-auth/api-key`, `@types/node`, `@types/pg`, `@types/react`, `@types/react-dom`, `@testing-library/dom`.

## Test coverage summary

- Command: `npx vitest run --coverage.enabled=false u1.test` (U1's tests only). All 202 tests pass against a real PostgreSQL 16 container; the suite ran green three times in a row.
- Full-suite line coverage with V8: 93.4% overall; `api` 86.5%, `worker` 83.8%, `web` 87.8%, `db` 81.3% (floor 80%; Build and Test measures it on the assembled project).
- Prettier check, ESLint, `tsc` on every workspace and the isolation check also pass.

### TDD record (Red runs)

| Step | Result of the Red run (`npx vitest run --coverage.enabled=false u1.test`) |
|---|---|
| 3 Database | 6 files failed, 1 passed; only the runner smoke test ran. `Cannot find module '../src/migrate.ts'` |
| 6 Repository | 6 files failed, 7 passed; 48 tests passed. `Cannot find module '../../src/db/pool.ts'`; `Cannot find package '@ce/api/db/pool'` |
| 9 Business logic | 5 files failed, 13 passed; 71 tests passed. `Cannot find module '../../src/domain/decide.ts'` (and `propose.ts`, `access/organisation.ts`) |
| 12 API, MCP, worker | 7 files failed, 18 passed; 127 tests passed. `Cannot find module '../../src/app.ts'`, `'../check-isolation.ts'`, `'../src/health.ts'` |
| 15 Web | 4 files failed, 25 passed; 174 tests passed. `Failed to resolve import "../src/pages/Decide.tsx"` (and `ItemPage`, `NewItem`, `SignIn`) |

Written after Green rather than before: coverage tests for the entry points (`api/test/http/main.u1.test.ts`, `web/test/app.u1.test.tsx`, the worker's start and config tests, after startup moved into `startApi`/`startWorker` and `App.tsx` split from `main.tsx`), the `ownersGroupId` seed change, and the fix for a shutdown crash the SIGTERM test caught (Better Auth's background trusted-origins lookup ran after the pool closed; it now fails closed and logs).

## Second attempt (2026-11-30): review-01 findings

Review `reviews/review-01.md` was NOT-READY with R-01 to R-08. This attempt fixed each one, tests first.

### Files changed in this attempt

- New: `api/src/domain/knowledge.ts`, `scripts/check-workflows.ts`.
- Changed: `api/src/app.ts`, `api/src/routes/v1.ts`, `api/src/mcp/server.ts`, `api/src/domain/read.ts`, `api/src/repo/proposals.ts`, `api/src/jobs/job-queue.ts`, `worker/src/main.ts`, `eslint.config.js`, `.github/workflows/deploy.yml`, `.github/workflows/release.yml`.
- Tests: `api/test/domain/read.u1.test.ts` (new R-06 test); the Red tests `api/test/lint/module-boundaries.u1.test.ts`, `worker/test/job-queue.u1.test.ts`, `worker/test/job-expiry.u1.test.ts` and `scripts/test/check-workflows.u1.test.ts` were already in the workspace, failing, and only reformatted by Prettier.
- Contract: an "Additive changes made by U1's implementation" paragraph under C3 in `inception/contract-design/contract-summary.md`.

### How each finding was handled

| ID | Resolution |
|---|---|
| R-01 | The deploy job runs only when `workflow_run.event == 'push'` and `head_repository.full_name == github.repository` (or on `workflow_dispatch`). Its first step after checkout (`fetch-depth: 0`) is `git merge-base --is-ancestor "$SHA" origin/main`, before `npm ci` or any build. `scripts/check-workflows.ts` reads the deploy job's own `if:` (comments do not count). Its test "passes on this repository" runs in `npm test`, so CI fails if the gate is removed. |
| R-02 | `RouteContext` now holds `knowledge` (from `createKnowledge(db)` in `domain/knowledge.ts`), `metrics` and `logError`, and no `Db`. Every knowledge operation runs inside `withOrganisation` in the domain layer. The ESLint rule for `api/src/routes/**` and `api/src/mcp/**` now refuses `**/db/pool*`, `pg`, `pg-boss` and `kysely`, type imports included. `module-boundaries.u1.test.ts` checks both the type and the lint rule. |
| R-03 | The worker is the one process that runs pg-boss maintenance (`supervise: true`, as `ce_worker`, which needs only its existing DML rights on `pgboss`). The api and `migrate` keep `supervise: false`. Retention: finished jobs are archived 12 hours after completion and the archive is deleted after 7 days (pg-boss defaults). After each maintenance run the worker sets a dead letter's `keep_until` to 30 days after it was dead-lettered (`applyDeadLetterRetention`, C3 `retentionDays: 30`). Tests: an abandoned active job comes back as attempt 2 after its expiry, and a dead letter is kept exactly 30 days. |
| R-04 | Implemented rather than recorded as omissions. `enqueue` takes `idempotencyKey` (scoped to the organisation and job type, serialised with a transaction advisory lock), `runAfter` and `version`. `Job` has `version`, `idempotencyKey`, `maxAttempts`, `createdAt` and `runAfter`. `fail(..., retryable: false)` ends the job at once as its final attempt. `defer` logs its reason with the job id only. `deadLetters` takes `{ type, cursor, limit }` (default 50, at most 200) and returns `{ deadLetters, nextCursor }`; a bad cursor is refused. The additive parts (`version`, `limit` and `nextCursor`, the idempotency window, where maintenance runs) are recorded under C3. |
| R-05 | NFR4.2 now targets `api/src/jobs/job-queue.ts` (tests: `worker/test/job-leases.u1.test.ts`, `worker/test/job-expiry.u1.test.ts`). The crash-recovery part is covered now that R-03 is fixed. NFR10.2 targets `api/src/domain/decide.ts` (test: `api/test/domain/decide-concurrency.u1.test.ts`). |
| R-06 | The visibility rule for open create proposals is now a SQL condition (`visibleTo` in `repo/proposals.ts`), used by both the list and the single-proposal read, so `limit` counts visible rows only. The old in-memory `canSee` was removed. |
| R-07 | `deploy` has `run-name: deploy <sha>`. `release` also requires a successful `deploy` run with that name. A deploy succeeds only after the live health check and W7 pass, and a rolled-back deploy ends as a failure. |
| R-08 | Ran on this machine (pulls work now): `docker compose build` built all four Compose images, `docker compose up -d --wait` brought every service up healthy (`migrate` exited 0), and the W7 check passed: `E2E_BASE_HOSTS=acme.localhost,globex.localhost E2E_CA_FILE=<Caddy root> npx vitest run --coverage.enabled=false e2e/w7.u1.test.ts` gave 1 file, 5 tests passed. The `.env` was generated with CI's own script and deleted afterwards, and the stack was taken down with `-v`. Not run: the `web-hosted` image, the hosted shape, the restart step and the rollback rehearsal. |

### TDD record for this attempt (Red runs)

`npx vitest run --coverage.enabled=false u1.test` before any fix: 4 files failed, 30 passed; 9 tests failed, 202 passed, 2 skipped.
- `module-boundaries`: `import type { Kysely } from 'kysely'` was not refused in `api/src/routes` or `api/src/mcp`.
- `job-queue`: `expected { …(5) } to deeply equal { …(9) }` (missing Job fields); idempotent enqueue gave two ids; `runAfter` not held; the non-retryable failure was retried; `deadLetters` returned no page (`Cannot read properties of undefined (reading 'map')`); `defer` logged nothing.
- `job-expiry`: `Cannot read properties of undefined (reading 'on')` (the worker exposed no supervising boss).
- `check-workflows`: `Cannot find module '../check-workflows.ts'`.
- R-06, a new test: `expected [] to have a length of 1 but got +0`.

### Results of this attempt

- `npx vitest run --coverage.enabled=false u1.test`: 34 files, 219 tests passed.
- Full suite with coverage (`npx vitest run --coverage.enabled=true`): 219 passed, exit 0 with every threshold met. V8 lines: all files 93.07%. Per package, counted from `coverage-final.json`: api about 95%, worker 83.8%, web about 95%, db about 82%.
- `npm run typecheck`: passes (root and five workspaces). `npm run lint`: no problems. `npm run format:check`: all files formatted.

## Tests written but not executed in this stage

| Test or check | Reason |
|---|---|
| `web-hosted` image, hosted-shape W7, restart (NFR10.7) and rollback rehearsal | Not in this attempt's scope (R-08 asked for compose up and W7). They run in CI's end-to-end job. |
| Caddy configuration for the hosted shape (`Caddyfile.hosted`) | Needs the `web-hosted` image and DNS; the self-hosted `Caddyfile` did run in the W7 check above. |
| GitHub Actions workflows (`ci`, `deploy`, `release`, `uptime`) | Run on the first pull request. The deploy and release gates are checked statically by `scripts/check-workflows.ts`. The gitleaks and oasdiff tags (v8.28.0, v1.11.7) are not yet checked against their registries. |

## Deviations from the plan

- Integration tests use the `postgres:16` image already on this machine and set `TESTCONTAINERS_RYUK_DISABLED=true` so no second image is pulled; each container is still stopped in teardown (`shortcut:` in `test/postgres.ts`).
- Docker base images are pinned to major/minor tags (`node:26`, `caddy:2.10`, `postgres:16`), not digests.
- The web page's owner field is free text (`group:<id>`), because U1 has no route listing people or groups; U18 replaces these pages.
- The Step 19 item for this summary, the source manifest and traceability is completed by this file and its two siblings.
