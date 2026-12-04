# NFR Design Questions — U8 ingestion framework

Inputs: `construction/u8-ingestion-framework/nfr-requirements/` (all six documents), `construction/u8-ingestion-framework/functional-design/functional-spec.md` and `inception/contract-design/contract-summary.md`.

Already settled and carried forward, not asked again:
- The worker touches the database only for the job queue; `api` owns U8's rows and the worker calls `/internal/ingestion/*` (functional design BR7.4).
- Credentials are sealed with U4's keyring; the worker opens them per sync (NFR5.3, NFR5.4). Text extraction is the Rust tool `ce-extract`, one child process per file (NFR12.3). S3 API through `@aws-sdk/client-s3`; Supabase Storage when hosted, an S3-compatible container in Compose (NFR12.4).
- Push limits reuse the existing shared `rate_limit_counters` table (`api/src/access/rate-limits.ts`), so every `api` copy shares the counts; two new rules, `connector_push_token` (60 a minute) and `connector_push_ip` (600 a minute).
- Metrics are exported by the process doing the work: health, push, upload intake, storage-removal and scheduler metrics by `api`; sync, extraction and save-to-job metrics by `worker` (both already serve `/metrics`).
- The worker gains `AI_KEY_ENCRYPTION_KEYS` and the object-store settings in its environment; Compose and the deploy docs are changed in U8's infrastructure design.

## Q1. [Architect] How an Admin downloads a raw file

The NFR requirements said raw downloads use 5-minute presigned object-store links, but the object store sits on the private network and is never exposed through Caddy, so a browser could not reach the link on a self-hosted install.

A. `api` streams the file itself: `GET /v1/source-documents/{id}/raw` checks the Admin role, reads the object and sends it as a download. No presigned links, nothing new exposed
B. Expose the object store through Caddy on its own path and keep presigned links
C. No raw download in U8; Admins see the stored text only, and raw download comes later if asked for
X. Other (please specify)

[Answer]: B

## Q2. [Security] How tightly the Rust extraction tool is shut in

Uploaded files are hostile input. The tool runs as a child process of the worker with a 60-second kill and a 512 MB memory cap.

A. Keep it inside the worker container: the tool has no networking code (CI bans network crates with `cargo-deny`), is started with an empty environment (so no keys or database settings reach it), and is given only its input file and a fresh scratch folder that is deleted afterwards
B. As A, and also run it in its own small container with networking switched off, which the worker calls; stronger isolation, one more container per install
C. As A, plus Linux sandboxing (seccomp and a read-only filesystem) applied by the tool itself at start-up
X. Other (please specify)

[Answer]: A

## Q3. [Architect] What happens when a whole provider is down

Each connection already counts its own failures and backs off to its next check. If Google itself is down, every organisation's Google connection fails on its own schedule.

A. Nothing extra: per-connection counting and check intervals are enough at this size, and each Admin sees their own connection's state
B. Add a per-kind circuit breaker: after 20 failures of one kind across all organisations within 5 minutes, pause that kind's syncs for 5 minutes and mark its connections "provider unavailable" rather than counting toward failure
X. Other (please specify)

[Answer]: B

## Q4. [Developer] Where U8's code lives

A. `api/src/ingestion/` (routes, scheduler timer, internal routes, removal jobs), `worker/src/ingestion/` (sync, push-setup and upload handlers), a new workspace package `connectors/` (`@ce/connectors`: the contract, the registry, the test connector, generated docs) and the Rust tool in `worker/extract/`
B. As A, but the Rust tool as its own top-level `extract/` folder with its own Dockerfile stage shared by any image that needs it
X. Other (please specify)

[Answer]: B

## Q5. [Architect] Which address the exposed object store uses (follow-up to Q1)

A presigned link is signed for the exact address and path the browser will use, and S3 servers cannot sit under a sub-path such as `/objects/` without breaking that signature. When hosted, Supabase Storage already has its own public address, so nothing is needed there. For self-hosted installs, Caddy has to give the object store an address of its own:

A. Its own name, `files.<install address>`: one more DNS name and certificate for each self-hoster (Caddy obtains the certificate automatically), allowing only signed GET requests through
B. The install's address on a second port (for example 9443): no new DNS name, but one more open firewall port, allowing only signed GET requests through
C. Go back to Q1 option A: `api` streams the file, nothing exposed
X. Other (please specify)

[Answer]: A

## Consolidated Summary Confirmation

- Raw downloads use presigned links valid for 5 minutes, issued only to Admins. Hosted: Supabase Storage's own public address. Self-hosted: Caddy serves the object store at its own name, `files.<install address>`, with its own certificate, and lets only signed GET requests through; everything else answers 403 (Q1, Q5).
- The Rust extraction tool stays inside the worker container: no networking code (CI bans network crates with `cargo-deny`), an empty environment, and only its input file and a fresh scratch folder deleted afterwards; plus the 60-second kill and 512 MB cap (Q2).
- A per-kind circuit breaker: after 20 failures of one kind across all organisations within 5 minutes, that kind's syncs pause for 5 minutes and its connections show "provider unavailable", without counting toward their own failure limit; the breaker state is kept by `api` so every copy agrees (Q3).
- Code lives in `api/src/ingestion/`, `worker/src/ingestion/`, a new workspace package `connectors/` (`@ce/connectors`), and the Rust tool in a top-level `extract/` folder with its own Dockerfile stage (Q4).
- Carried in: push limits reuse the shared rate-limit table; each process exports the metrics for its own work; the worker gets the keyring and object-store settings in its environment through infrastructure design.

Does this all look correct before I generate the artifact?

- Looks correct
- Request changes

[Answer]: Looks correct
