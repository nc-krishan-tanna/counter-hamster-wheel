# NFR Requirements Questions — U8 ingestion framework

Inputs: `construction/u8-ingestion-framework/functional-design/functional-spec.md` and `rules.md`, `inception/requirements-analysis/requirements.md` (NFR1, NFR4 to NFR6, NFR10 to NFR15) and `inception/contract-design/contract-summary.md` (C1, C3, C4, C8).

Already settled and carried forward, not asked again:
- Event-first syncing; safety check every 15 minutes with push, every 2 minutes without; Sync now (functional design Q9). NFR1: 95% of proposals within 5 minutes of the save in the source.
- The worker touches the database only for the job queue; `api` owns U8's rows (BR7.4). Raw files and text live in an S3-compatible object store, MinIO locally and self-hosted (functional design Q8).
- No content, titles or credentials in logs, metrics, payloads or errors (NFR6, BR7.2). Row-level security on every U8 table and an isolation test for every new route and job type (NFR14).
- Tests first, 80% line coverage, CI blocks the merge; TypeScript strict, Prettier, ESLint (team practice, NFR11).
- Hosted data, backups included, stays in the EU region (NFR15); the hosted database is Supabase (U1 infrastructure design).
- Organisation AI keys are sealed in PostgreSQL with the install's keyring (`AI_KEY_ENCRYPTION_KEYS`, U4); there is no separate secret manager today.

## Q1. [Security] Where connection credentials are kept

Connections hold provider tokens (OAuth refresh tokens, bot tokens) and push signing secrets. The worker needs them for every sync, but it may not read the database.

A. Sealed in PostgreSQL with the same keyring as U4's AI keys (one sealing implementation, rotation already supported). `api` hands the worker the sealed value when a sync starts; the worker holds the keyring and opens it in memory for that sync only
B. Sealed the same way, but `api` opens them and sends the plain credentials to the worker over the internal network for each sync; the worker holds no keyring
C. In an external secret manager (for example HashiCorp Vault or a cloud secret service), a new dependency for self-hosters
X. Other (please specify)

[Answer]: A

## Q2. [Developer] How text is pulled out of uploaded files

Uploads can be PDF, Word, PowerPoint, Excel, plain text or Markdown (functional design Q3), and must be parsed safely (limits against zip bombs and damaged files).

A. Established Node libraries inside the worker: `unpdf` (pdf.js) for PDF and `officeparser` for Word, PowerPoint and Excel, each run in a separate worker thread with a time and memory limit. No new container
B. Apache Tika as a new container that the worker calls; handles every format, but adds a Java container (about 500 MB) to every install
C. A small Rust extraction tool inside the worker image, using Rust crates for each format
X. Other (please specify)

[Answer]: C

## Q3. [Performance] How much a single connection should handle

NFR4 sizes the product for a 100-person organisation on one host. A first sync of a big Drive or SharePoint can list tens of thousands of files.

A. Design for up to 50,000 documents per connection: the first full sync may take up to 12 hours and runs at low priority; after that, a pushed change becomes a `content.changed` job within 60 seconds (95%), leaving 4 minutes of NFR1 for extraction; the worker runs at most 4 syncs at once per copy
B. As A, but up to 10,000 documents per connection and a first sync within 2 hours
C. No fixed size; measure in U20's load check and tune then
X. Other (please specify)

[Answer]: C

## Q4. [Reliability] Backups of stored files

The database is backed up daily (Supabase when hosted; self-hosters back up their own PostgreSQL). Raw files and text are in the object store. Synced documents can be fetched again from their source; uploads cannot.

A. Hosted: use Supabase Storage (S3-compatible, same EU project and backups) as the object store. Self-hosted: the MinIO data volume is backed up with the database, and `deploy/README.md` says how. Either way, a lost synced document is re-fetched on the next full sync
B. Back up uploads only; synced content is re-fetched after a loss
C. No object-store backups; document this as a known limit
X. Other (please specify)

[Answer]: A

## Q5. [Performance] U8's share of the 5-minute proposal target (follow-up to Q3)

You chose to measure sizes in U20. U8 still needs one measurable target of its own, so its tests and metrics can show whether it leaves extraction enough of the 5 minutes in NFR1. Should U8 carry one?

A. Yes: 95% of pushed changes become a `content.changed` job within 60 seconds, measured from the push arriving to the job being queued and exported as a metric; without push, the 2-minute check bounds it. Document counts, first-sync time and syncs at once per worker copy (starting at 4) are measured and tuned in U20
B. No U8 target; only NFR1 end to end is measured, once U9 exists
C. Yes, but 30 seconds
X. Other (please specify)

[Answer]: B

## Consolidated Summary Confirmation

- Connection credentials and push signing secrets are sealed in PostgreSQL with the same keyring as U4's AI keys; `api` hands the worker the sealed value when a sync starts, and the worker opens it in memory for that sync only, so the worker also gets the keyring (Q1).
- Text is pulled out of uploads by a small Rust extraction tool inside the worker image, using Rust crates per format, run with time and memory limits. This is the project's first Rust code, so CI adds `cargo test`, `rustfmt` and `clippy` (Q2).
- No fixed size targets in U8: document counts, first-sync time and how many syncs run at once are measured and tuned in U20's load check (Q3).
- Hosted: Supabase Storage (S3-compatible, same EU project and backups) is the object store. Self-hosted: the MinIO volume is backed up with the database, documented in `deploy/README.md`. A lost synced document is re-fetched on the next full sync (Q4).
- U8 carries no latency target of its own; only NFR1 end to end is measured, once U9 exists. U8 still exports its sync and push timings as metrics (Q5).

Does this all look correct before I generate the artifact?

- Looks correct
- Request changes

[Answer]: Looks correct
