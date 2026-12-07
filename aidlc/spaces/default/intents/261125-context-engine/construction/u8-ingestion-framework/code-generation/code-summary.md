# Code Summary — U8 ingestion framework

U8 is built as planned in `code-generation-plan.md` (Steps 1 to 37, all ticked), tests first (Red, Green, Refactor) per the team's Testing Contract. It adds the connector contract and a shared registry (`@ce/connectors`) with a generated contract document; Admin-managed connections with tested credentials, scopes, health, a failure banner and notifications; syncing that is event-first (push, listener stretches, a 1-minute scheduler, Sync now) with one run per connection, page-by-page commits and hash-based versions that publish `content.changed`; uploads read by a separate Rust extraction tool (`ce-extract`); source documents, versions, raw files and text in an object store (Garage self-hosted, Supabase Storage hosted) under the sensitive-content policy; the content removal jobs; metrics, alerts and allow-list logs.

## Files

### Created

| File | What it is |
|---|---|
| `db/src/migrations/0018_ingestion.ts` | `connector_kinds`, `connections`, `push_subscriptions`, `source_documents`, `source_document_versions`, `sync_runs` with row-level security, checks and indexes; the built-in upload connection trigger; `ingestion_push_target(hash)` and `ingestion_account_taken(kind, ext)` definer functions |
| `connectors/` (`src/contract.ts`, `registry.ts`, `check.ts`, `docs.ts`, `test-fixture/`, `docs/connector-contract.md`) | C4 in code, the shared registry, the start-up contract check, the generated contract document, the test connector |
| `extract/` (`src/main.rs`, `pdf.rs`, `ooxml.rs`, `xlsx.rs`, `text.rs`, `limits.rs`, `tests/extract.rs`, `deny.toml`), `Cargo.toml`, `Cargo.lock`, `rust-toolchain.toml` | `ce-extract`: text from PDF, Word, PowerPoint, Excel, Markdown and text, with resource limits and an empty environment |
| `api/src/ingestion/` | `core`, `repo`, `object-store`, `connector-fetch`, `content-hash`, `wire`, `sync-service`, `health`, `breaker`, `push-service`, `push-intake`, `scheduler`, `upload-routes`, `upload-service`, `source-documents`, `content-jobs`, `connections-service`, `routes`, `internal-routes`, `log`, `index` |
| `worker/src/ingestion/` | `api-client`, `credentials`, `sync-handler`, `push-setup-handler`, `listen-handler`, `upload-handler`, `index` (runner pools) |
| `deploy/garage.toml`, `deploy/garage-init.ts` | Garage single-node settings; the one-shot bucket and key set-up |
| `test/garage.ts`, `test/fixtures/u8/` | Garage test container; deterministic file fixtures (`build.ts`) |
| `db/test/ingestion-schema.u8.test.ts`, `connectors/test/*`, `api/test/ingestion/*`, `api/test/jobs/runner-defer.u8.test.ts`, `api/test/alerts.u8.test.ts`, `api/test/isolation/isolation.u8.test.ts`, `worker/test/ingestion/*`, `extract/tests/extract.rs` | U8's tests |
| `e2e/w-ingestion.u8.test.ts` | End-to-end check through the containers (self-hosted and hosted shapes) |

### Changed

| File | Change |
|---|---|
| `db/src/migrate.ts`, `schema.ts`, `queues.ts`, `seed.ts`, `ai-key-seal.ts`, `reseal-ai-keys.ts` | Migration 0018, table types, the nine job types, reseal of connection credentials |
| `db/src/config.ts` | `migrate --check` names the four hosted object-store keys |
| `api/src/jobs/runner.ts`, `worker/src/runner.ts` | `DeferError`: re-schedule without using an attempt |
| `api/src/access/rate-limits.ts` | Push and connector-kind breaker limits |
| `api/src/notifications/*` | The three U8 Notify kinds and their subjects |
| `api/src/settings/*` | Switching to discard needs `existingRawContent` (BR6.3) |
| `api/src/domain/errors.ts` | Problem `connection-conflict` (409) |
| `api/src/metrics.ts`, `api/src/alerts.ts`, `worker/src/metrics.ts` | Ingestion metrics; storage-error, breaker-open and push-rejection alerts |
| `api/src/config.ts`, `worker/src/config.ts` | Object-store and `INGESTION_*` settings |
| `api/src/app.ts`, `api/src/main.ts`, `worker/src/main.ts` | Ingestion wiring, runners, scheduler |
| `api/openapi/v1.yaml` | Tag `connections` and its routes |
| `compose.yaml`, `compose.hosted.yaml`, `deploy/Caddyfile`, all Dockerfiles, `.env.example`, `deploy/README.md` | Garage, garage-init, the `files.` site, the Rust build stage, settings and upgrade notes |
| `.github/workflows/ci.yml`, `deploy.yml` | Rust coverage and `cargo deny`, connector-docs check, Garage secrets and a hosted-shape storage stand-in, U8 end-to-end runs; preflight note |
| `eslint.config.js` | Module boundaries for `ingestion`, `connectors` and the worker |
| `scripts/check-isolation.ts` | U8 tables, public and internal routes |
| `vitest.config.ts` | End-to-end files run one at a time |
| Existing tests | `routes.u1`, `main.u1`, `worker.u1`, `repo.u7`, `routes.u7`, `upgrade.u2`, `check-isolation.u2` adjusted (see the diary) |
| `inception/contract-design/contract-summary.md` | C1, C3, C4, C7 (`Notify`) updates and the self-hosters' release note |

## Deviations from the plan

Recorded with reasons in `memory.md` (Deviations and Interpretations). In short:

- `content.changed` added to `JOB_TYPES` (a queue pg-boss needs; it has an isolation test).
- `0018_ingestion.ts` edited in place to add U8's admin activity actions (not yet shipped).
- New problem code `connection-conflict`.
- The connections list does not return `externalAccountId` (it could echo a credential).
- Extra internal route `GET /internal/ingestion/uploads/{id}`; the upload task answer carries `mediaType`; worker storage failures are reported to api.
- Connection gauges read per organisation under RLS, not through a new system-role function.
- `INGESTION_TEST_CONNECTOR` names the test-kind switch; `E2E_SHAPE=hosted` selects the hosted e2e shape.
- `.env.example` Garage commands strip the newline `set-env-key.sh` refuses.
- `vitest.config.ts`: e2e files run one at a time, because W9 deactivates the shared seeded contributor while other files use its session.
- **`pdf-extract` dropped (the person's decision, 2026-12-07).** PDF text now comes from `lopdf`'s own `extract_text`, with `lopdf` built without default features, so `chrono` (RUSTSEC-2026-0543) and `ttf-parser` (RUSTSEC-2026-0192) left the dependency tree; nothing was added to `deny.toml`. The existing test `a_truncated_pdf_is_damaged` went red (`no-text` instead of `damaged`: lopdf rebuilds a truncated file and reads the missing content stream as empty), so `pdf.rs` now treats a page whose content stream is missing as damaged.
- **`serde_json` patch update (the person's decision, 2026-12-07).** `cargo update -p serde_json` moved `Cargo.lock` from 1.0.154 to 1.0.157 (no `Cargo.toml` change), clearing RUSTSEC-2026-0649 and RUSTSEC-2026-0650; `cargo deny check` now passes in full.
- One edit to `repo.ts` was made with `perl -0pi` instead of the file tools (process slip, covered by tests).

## Results

| Check | Result |
|---|---|
| `npx vitest run --coverage.enabled=false u8.test` | 24 files, **247 tests passed** |
| Full suite `npx vitest run` (with coverage) | 163 files, **1257 tests passed**, 0 failed; all files 93.54% lines; `api/src/ingestion` 97.35%, `worker/src/ingestion` 89.31%, `connectors/src` 87.5%; the 80% floors (overall, api, worker, web) pass |
| `cargo fmt --check`, `cargo clippy --all-targets -D warnings`, `cargo llvm-cov -p ce-extract --fail-under-lines 80` | Pass; 38 Rust tests; **90.85% lines** (after dropping `pdf-extract`) |
| `cargo deny check` | Passes in full (advisories, bans, licences, sources), with no ignores, after dropping `pdf-extract` and updating `serde_json` to 1.0.157 |
| `npm run typecheck`, `npm run lint`, `npm run format:check` | Pass |
| `npm run check:isolation`, `npm run check:connector-docs`, `scripts/check-workflows.ts` | Pass |
| Construction Verification Command (`e2e/`, self-hosted shape, containers rebuilt with `docker compose --profile dev build`) | 7 files, **30 tests passed**, including the 6 of `w-ingestion.u8` |

The hosted e2e shape (Garage stand-in on the CI network) runs only in CI.

## Sources

- `code-generation-plan.md` (the approved plan) and `unit-test-instructions.md`.
- `../functional-design/`, `../nfr-requirements/`, `../nfr-design/`, `../infrastructure-design/`.
- `inception/contract-design/contract-summary.md` (C1, C3, C4, C7).
- The team's Testing Contract (TDD, 80% line coverage, TypeScript and Rust, CI).
