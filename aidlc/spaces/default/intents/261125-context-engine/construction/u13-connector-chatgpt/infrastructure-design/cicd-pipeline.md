# CI/CD Pipeline — U13 ChatGPT projects connector

U13 is a library in `@ce/connectors`, run by the existing `api` and `worker` images. It adds no image, container, volume, port, environment variable or secret.

Its infrastructure changes are:
- a database migration, `0021_export_imports.ts`, run by the existing `migrate` step;
- two npm dependencies, `yauzl` and `stream-json`;
- a fourth runner pool with one slot inside `worker`;
- one memory test job in CI.

The worker keeps its 1 GB limit, which is the person's choice in NFR Design (Q1 C). The existing pipeline is U1's, U2's and U8's (`.github/workflows/ci.yml`, `deploy.yml`, `release.yml`, `compose.yaml`, `deploy/README.md`), with the U10 to U12 additions. This file lists only what changes for U13. No questions were needed: the NFR design settles every point.

## Build

- **Dependencies.** `yauzl` (MIT) and `stream-json` (BSD-3-Clause) go into `connectors/package.json`, with `@types/yauzl` as a dev dependency, all pinned in `package-lock.json`.
  - Both are permissive licences, already accepted elsewhere in the project. CI has no npm licence checker, so the pull request states both licences and the reviewer confirms them.
  - Neither package has install scripts or native code, so the images' `npm ci` is unchanged.
- **Image contents.**
  - The `api` and `worker` Dockerfiles already copy `connectors/src`.
  - `worker/src/ingestion/export-thread.ts` runs as a `worker_threads` entry from the same source tree. The worker runs `node worker/src/main.ts` on Node 26's built-in type stripping, which applies to a thread's `.ts` entry too, so no build step is added.
  - The thread entry is a few lines that call `runExport(port)`. `runExport` holds all the logic and is tested in-process over a `MessageChannel`, so coverage sees it. One test starts a real `Worker` to check the wiring.
  - Code Generation confirms the thread starts inside the built image. The end-to-end job does not start an import, so this check is part of Code Generation's build and test step.
  - The `migrate` image already copies `db/src/migrations`, so `0021` ships with it.
- **Queues.** The two new job types are added to `JOB_TYPES` in `db/src/queues.ts`. `setupJobQueue` passes their per-type expiry and retry options to `ensureQueue`, which creates them. The `migrate` step runs this before `api` and `worker` start; `api` and `worker` never create queues. The types are new, so no existing queue needs its options changed.
- **Switching the kind on.** The registry entry in `connectors/src/registry.ts` is the only place the kind is switched on. A kind that fails U8's start-up contract check is caught by the end-to-end job and the deploy health check.

## Tests in CI

| Existing CI step | U13 adds | Gate |
|---|---|---|
| `npm run lint` | The ESLint block for `connectors/src/chatgpt/**`: no global `fetch`, `XMLHttpRequest` or `WebSocket`; no `node:http(s)`, `net`, `tls`, `dgram`, `undici` or `openai`; U8's connector import ban kept | Any finding blocks the merge (NFR5.33) |
| `npm run typecheck` | Strict TypeScript over `connectors/src/chatgpt/`, the C4 additions (`exportImport`, `readExport`, nullable account) and the U8 changes | An error blocks the merge |
| gitleaks | Nothing new to allow. Test API keys are made-up strings built at test start; zip fixtures are built at test time from made-up projects, conversations and people; no export file is committed | A finding blocks the merge (NFR5.34) |
| `npm test` (Vitest, tests first, 80% line coverage) | **Connector tests** with a fake `ctx.fetch` answering synthetic Compliance API responses: every C4 operation, error mapping, the 29-day clamp with boundary tests, project fail-closed cases, planted-marker leak tests, a throwing global `fetch`, and a recorder asserting GET only to the fixed origin. **Zip tests** on synthetic zips built at test time: every hostile case in NFR5.35 (bomb, understated sizes, overlap, out of range, 100,001 entries, 17 MB directory, 1,001 shards, duplicate, path and case tricks, encrypted, nested, non-zip), Zip64 within limits accepted, a 25 MB conversation skipped, and a single 200 MB string skipped (generated as a stream, never held). **U8 tests:** status-change edges (a `failed` row is never written `done`), caps under two concurrent uploads, 413 with the multipart upload aborted, renew 409 on a lost claim, the watchdog with fake timers, `finish` for an export leaving health untouched, the breaker exemption, the scheduler skip, the orphan clean-up of `exports/`, and `getRange` bounds | A failing test blocks the merge. The existing 80% line threshold for `connectors/src/**`, `api/src/**` and `worker/src/**` in `vitest.config.ts` applies unchanged (NFR11.6) |
| Database tests (existing `db` project) | Migration `0021` applies on top of `0020`. `export_imports` has the organisation column and row-level policy, so organisation A cannot read or write B's rows. Removing a connection removes its imports. `JOB_TYPES` includes both new types with their options | A failing test blocks the merge (NFR12.27, NFR14.7) |
| `npm run check:connector-docs` | The C4 changes are written into the contract source, and `connectors/docs/connector-contract.md` is regenerated in the same pull request | A mismatch fails CI |
| `npm run check:isolation` | `export_imports` in `ISOLATED_TABLES`; isolation tests for the four export routes, the renew route and both job types | A missing policy or test fails CI (NFR14.7) |
| OpenAPI breaking-change check | New export routes only; the existing routes are unchanged | Additive changes pass; a breaking change fails |
| End-to-end (Compose) | Nothing new. U8's ingestion end-to-end test keeps covering the sync path with its fixture kind, now over migration `0021`, with the fourth pool started. No test calls OpenAI | Unchanged |

**New: the `load-u13` CI job.** A new job in `.github/workflows/ci.yml`, a copy of `load-u3` with its own path list and command:
- **When it runs.** On pull requests that change a path listed in `test/load/u13-paths.txt`:
  - `connectors/src/chatgpt/**`;
  - `worker/src/ingestion/export-*`;
  - `worker/src/ingestion/index.ts`;
  - `api/src/ingestion/object-store.ts`;
  - `test/load/u13*`.

  There is no scheduled run: CI has no `schedule:` trigger, and none is added.
- **What it runs.** `npx vitest run --coverage.enabled=false test/load/u13.load.ts`. The name matches the `*.load.ts` pattern that `vitest.config.ts` keeps out of the normal suite.
- **Timeout.** `timeout-minutes: 75`. That covers `npm ci`, about 5 minutes to build the fixtures as streams, and the 30-minute import bound with room to spare, so a slow import fails on the test's own assertion rather than being cancelled.

The test starts a real worker process (`worker/src/main.ts`, test settings) against a local object store fake and the fixture connector kind, and samples the RSS of that process every 100 ms. It checks:

1. **Export share (NFR4.15).** With nothing else running, peak RSS minus the RSS before the job stays at most 256 MB for:
   - a 200 MB export of 20,000 synthetic conversations, including one of 19 MB and one of 19 MB made of millions of tiny nodes;
   - a 25 MB conversation, which is skipped;
   - a page of text full of control characters, closed by its serialised size.

   The import finishes within 30 minutes.
2. **Worst case under the container limit.** While four fixture-kind syncs run at U8's page size and the 200 MB export imports, the worker process's absolute peak RSS, threads included, stays at most `mem_limit − 512 MB − 64 MB`.
   - `mem_limit` is read from the `worker` service in `compose.yaml`, so the threshold follows the real limit.
   - The 512 MB is one document extraction. Extraction is a separate `ce-extract` process with its own 512 MB address-space limit (U8 security design), so its share is counted at that cap rather than run.
   - The 64 MB is a margin for the container's other processes.
   - At 1 GB the threshold is 448 MB.

A breach fails the job and blocks the merge.

No OpenAI credential is stored in GitHub, and no CI step reaches OpenAI.

## Worker memory baseline

The NFR design splits the worker's 1 GB as:
- 512 MB for one extraction;
- 256 MB for one export job;
- 256 MB for Node, the four sync runners and their pages.

The third share has not been measured; check 2 of `load-u13` measures it together with an import, which is the case that matters.

- **If check 2 fails** (the fallback).
  - Raise the `worker` `mem_limit` in `compose.yaml` to `1280m`. Check 2's threshold rises with it, to 704 MB, because it is read from the same file.
  - Update U8's sizing note in `deploy/README.md`.
  - Record the measured figure and the change in the pull request.
  - Check 1 (256 MB for the export) does not change.

  This does not ask the person again: their choice was about how big an import may be and whether uploads wait, not about a fixed 1 GB.

## Deploy and release

- **Deploy.** Unchanged:
  - A merge to `main` builds the images.
  - `migrate` runs `0021` before `api` and `worker` start.
  - The deploy counts as done when the existing health check passes.
  - A version tag on `main` publishes the versioned images for self-hosters.
- **The migration.** `0021` only creates an empty table with its policy, grants and foreign key. It rewrites no data, so it runs in well under a second on any install.
- **Object store.** Unchanged. Exports use the existing bucket under `exports/`. Abandoned multipart uploads are removed by the daily orphan clean-up, so no lifecycle rule has to be set by operators.
- **Metrics and alerts.** `ingestion_export_imports_total{result}` joins the worker's existing `/metrics`. No alert rule is added: a failed import is shown to the uploader in the import report, and a rise in `failed` is an operator hint, not a page.
- **After deploy.** Admins of our live copy can add a ChatGPT connection in Settings. Export-only needs nothing else. The Compliance API path needs an Enterprise workspace owner's key, which is the Admin's to set up, guided by U19's help text.

## Rollback

- **How.** Redeploy the previous image tag without running the older `migrate`, as `deploy/README.md` says ("Roll back without a migration"). The previous code never reads `export_imports`, so it works on the `0021` schema.
- **Previous images do not list the `chatgpt-projects` kind.**
  - A ChatGPT connection made after U13 cannot sync until the images are rolled forward. U8 records that as a failure on that connection only, and other connections carry on.
  - Queued `export.scan` and `export.import` jobs have no handler in the previous worker. They stay queued until roll-forward, or expire.
  - The previous `source.orphan-cleanup` deletes every object no row it knows references. It does not know `export_imports`, so it deletes the stored export zips during the daily run after a rollback.
    - After roll-forward, an import whose zip is gone fails with 'the export could not be read', and the person uploads it again.
    - No content is lost: the zip is only a copy of what ChatGPT exported.
  - Import rows stuck in `scanning` or `importing` hold the uploader's one-open-import cap. They are failed by the clean-up once they are more than 2 hours old, at its first daily run after roll-forward.
    - Until then that person cannot start another import.
    - The code plan's follow-up on stale rows, below, would shorten this.
- **The migration is not reversed.** `0021` stays on rollback. Should it ever have to be reversed, the database is restored from backup as `deploy/README.md` describes.

## Review follow-ups for the code plan

Carried from the NFR design's second review:
- **The person's import cap.** The daily clean-up means a crashed import can hold the one-per-person cap for up to a day. The code plan decides whether the upload route fails a stale row of that person's itself.
- **Busy claims.** A claim-busy skip fails the import. The code plan considers requeueing it with a delay instead.
- **Heap estimate.** A 20 MB conversation of millions of tiny nodes may exceed the heap estimate. `load-u13` includes such a fixture; if the thread runs out of memory, the import fails cleanly as designed.

## Sources

- `../nfr-design/security-design.md`, `../nfr-design/logical-components.md`, `../nfr-design/nfr-design-questions.md`, `../nfr-design/reviews/review-02.md`.
- `../nfr-requirements/tech-stack-decisions.md` (NFR4.15, NFR10.12, NFR11.6, NFR12.23 to NFR12.27, NFR13.13, NFR15.2); `../nfr-requirements/security-requirements.md` (NFR5.33 to NFR5.38, NFR6.11, NFR6.12, NFR14.7).
- `../functional-design/functional-spec.md`.
- `inception/domain-design/components.md` and `inception/contract-design/contract-summary.md` (C4).
- `.github/workflows/ci.yml` (existing steps and the load-test job), `compose.yaml` (worker 1 GB), `deploy/README.md`, `vitest.config.ts`, `db/src/queues.ts`.
- `../../u12-connector-slack/infrastructure-design/cicd-pipeline.md` (pattern).
