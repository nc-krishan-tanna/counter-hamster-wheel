# Logical Components — U13 ChatGPT projects connector

Where each NFR design applies, for Infrastructure Design. Designs are in `security-design.md`, and workflows are in `../functional-design/functional-spec.md`.

U13 is a library (kind library) run inside U8's `api` and `worker` processes. It adds no service or container. Its storage changes are one new U8 table, `export_imports`, and short-lived objects under `exports/` in the existing object store.

## Components

| Component | Lives in | Responsibility | Failure domain and blast radius |
|---|---|---|---|
| ChatGPT connector entry | `connectors/src/chatgpt/index.ts`, `manifest.ts`, listed in `connectors/src/registry.ts` | C4 operations, `exportImport`, `readExport`; checked by U8's start-up contract check | Kind refused at start-up if it fails; other kinds unaffected |
| Credentials and cursor | `credentials.ts`, `cursor.ts` | Both-or-neither key and workspace; cursor clamped to 29 days | One call; a bad cursor restarts a 29-day listing |
| Compliance API client | `client.ts`, `schemas.ts`, `errors.ts` | GET only over `ctx.fetch`, answers checked, C4 error mapping | One request, one C4 error |
| Projects and listing | `projects.ts`, `listing.ts` | Project list, per-run lookup (fail closed), log-event listing | One check of one connection |
| Day builder | `day.ts` | Canonical conversation-day text and id for both paths | One document |
| Export reader | `export/zip.ts`, `export/conversations.ts`, `export/read-export.ts` | Zip checks, chunked parsing with the 20 MB cap, entries out | One import; a hostile file is refused, an oversized conversation skipped |
| Export jobs | `worker/src/ingestion/export-handler.ts`, `export-thread.ts`, pool in `index.ts` | One-slot pool; thread with a capped heap; ranged reads; page ack; renewal and watchdog | One import; running out of memory ends the thread only |
| U8 export store and routes | `db/src/migrations/0021_export_imports.ts`, `api/src/ingestion/export-repo.ts`, `export-routes.ts` | Table and row-level security, status-change function, caps under locks, upload streaming, report and choose | One organisation's imports |
| U8 run and job changes | `sync-service.ts`, `internal-routes.ts`, `scheduler.ts`, `connections-service.ts`, orphan clean-up, queue set-up in `db/src/queues.ts` | `export` trigger, breaker exemption, renew, finish without touching health, scheduler skip, nullable account, export clean-up, job expiry | One connection's runs |

## Files changed outside `connectors/src/chatgpt/`

| File | Change | Component |
|---|---|---|
| `connectors/src/contract.ts` | `exportImport`, `readExport`, nullable `externalAccountId` | Connector entry |
| `connectors/src/registry.ts` | registers the kind | Connector entry |
| `eslint.config.js` | block for `connectors/src/chatgpt/**` | Compliance API client |
| `connectors/package.json` | `yauzl`, `stream-json` (and their type packages) | Export reader |
| `db/src/migrations/0021_export_imports.ts` | table, row-level security, grants, foreign key with cascade | U8 export store |
| `api/src/ingestion/object-store.ts` | `getRange` on `OrganisationStore`, the real store and `countingStore` | U8 export store |
| `api/src/ingestion/export-repo.ts`, `export-routes.ts` | new | U8 export store and routes |
| `api/src/ingestion/connections-service.ts` | nullable account, credential switch (BR6.2) | U8 run changes |
| `api/src/ingestion/sync-service.ts`, `repo.ts` | `export` trigger, breaker exemption with skip reason, renew, finish without health | U8 run changes |
| `api/src/ingestion/internal-routes.ts` | `POST /internal/ingestion/sync-runs/{id}/renew` | U8 run changes |
| `api/src/ingestion/scheduler.ts` | skips export-only connections | U8 run changes |
| orphan clean-up handler | `exports/` objects, abandoned multipart uploads, stale imports | U8 run changes |
| `db/src/queues.ts` | `export.scan` and `export.import` in `JOB_TYPES`; per-type expiry and retry options in `setupJobQueue`, applied to existing queues too | U8 run changes |
| `worker/src/ingestion/index.ts` | fourth pool, one slot | Export jobs |
| `worker/src/ingestion/export-handler.ts`, `export-thread.ts` | new | Export jobs |
| `worker/src/ingestion/api-client.ts` | export start, renew, page commit and status calls | Export jobs |
| `worker/src/metrics.ts` | `ingestion_export_imports_total{result}` | Export jobs |
| `scripts/check-isolation.ts` | `export_imports` in `ISOLATED_TABLES` | U8 export store |

## Shared resources

- **`ctx.fetch` (U8).** The guarded HTTPS fetch. U13 adds no outbound path of its own.
- **Object store (U8).** Export zips under `exports/<organisation>/<import>.zip`, read in ranges through `forOrganisation`, deleted at the end of an import and swept daily.
- **Worker memory (1 GB, U8).** Shared as 512 MB for one extraction, 256 MB for one export job, and 256 MB for Node and the sync runners (`security-design.md`, Memory).
- **Run claim (U8).** An export run and the API check of the same connection take turns.
- **OpenAI's Compliance API allowances.** Per workspace. The cursor keeps each 2-minute check small.

## What Infrastructure Design needs from U13

- **Nothing new to run.** No new container, secret, environment variable or network rule. The Compliance API is public HTTPS, already allowed by `ctx.fetch`.
- **Worker memory.** Stays at 1 GB. Measure the worker's baseline at peak sync to confirm Node and the four sync runners stay within 256 MB. The U8 runbook note on `INGESTION_UPLOAD_CONCURRENCY` gains: "an export job (256 MB) may run beside each extraction".
- **One database migration,** `0021_export_imports.ts`, run by the existing migration step.
- **Two new npm dependencies** in `@ce/connectors`, licences checked like every dependency.
- **Object store.** The orphan clean-up removes abandoned multipart uploads under `exports/`. A bucket lifecycle rule is optional.
- **One new metric,** `ingestion_export_imports_total{result}`. A rise in `failed` is an operator hint, not a page.
- **Setup help (U19).** Explain:
  - where ChatGPT's data export lives;
  - that only project conversations are imported, and conversations over 20 MB are skipped;
  - for Enterprise, how a workspace owner creates a Compliance API key;
  - that leaving both fields empty means export-only.

## Sources

- `security-design.md` and `nfr-design-questions.md` (Q1 C).
- `../nfr-requirements/security-requirements.md`, `../nfr-requirements/tech-stack-decisions.md`.
- `worker/src/ingestion/index.ts` (runner pools), `worker/src/config.ts`, `api/src/ingestion/object-store.ts`, `compose.yaml` (worker 1 GB).
- `../../u8-ingestion-framework/infrastructure-design/infrastructure-specification.md`.
- `../../u12-connector-slack/nfr-design/logical-components.md`.
