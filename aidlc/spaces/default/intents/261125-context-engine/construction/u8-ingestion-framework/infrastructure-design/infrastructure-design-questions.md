# Infrastructure Design Questions — U8 ingestion framework

Inputs: `construction/u8-ingestion-framework/nfr-design/` (all six documents), `construction/u8-ingestion-framework/functional-design/functional-spec.md`, `inception/domain-design/components.md` and `inception/contract-design/contract-summary.md`.

Already settled and carried forward, not asked again:
- Hosted: Supabase Storage (S3 endpoint, same EU project and backups) as the object store; self-hosted and local: an S3-compatible container in Compose, its volume backed up with the database (NFR requirements Q4).
- Self-hosted raw downloads go through `files.<install address>` in Caddy, signed `GET`/`HEAD` only (NFR design Q1, Q5). Local development uses `files.localhost`, which Caddy's local certificate authority already covers.
- The Rust tool lives in a top-level `extract/` folder with its own Dockerfile stage (NFR design Q4). CI already has a `rust` job that switches on once a root `Cargo.toml` exists; U8 adds it as a Cargo workspace with `extract` as its member.
- The worker gains `AI_KEY_ENCRYPTION_KEYS`, the object-store settings and `API_INTERNAL_URL` (already set) in its environment. Its memory limit rises from 256 MB to 1 GB, because one extraction may use up to 512 MB alongside Node.
- The hosted push address is the bare service address (`https://<service address>/v1/connector-push/<token>`), because the push route finds the organisation from the token, not the address.

## Q1. [Platform] Which S3-compatible server runs in Compose for local and self-hosted installs

The design needs only the S3 API (put, get, delete, presigned GET, list by prefix). The choice ships to every self-hoster.

A. SeaweedFS: Apache-2.0 licence (no copyleft question for an open-source product), maintained images, S3 gateway with presigned links; heavier than the others (about 200 MB of memory at rest)
B. Garage: AGPL-3.0, a small single Rust binary built for self-hosting (about 50 MB at rest), S3 API with presigned links; needs a one-off layout step at first start, which an init container does
C. MinIO: AGPL-3.0, the best-known S3 server; its free community images are no longer published routinely, so the install would pin the last published image
X. Other (please specify)

[Answer]: B

## Q2. [Platform] Backups of hosted files (found after the summary)

The NFR requirements (Q4) assumed hosted files in Supabase Storage are covered by Supabase's backups. They are not: Supabase's daily backups hold the database, including the list of stored files, but not the files themselves. Synced documents can be fetched again from their sources; uploaded files cannot. How should hosted files be protected?

A. A nightly copy of the hosted bucket to a second S3-compatible bucket in the EU (a different provider, so one provider's loss does not take both), by an `rclone sync` job on the hosted machine; copies kept 7 days, matching the database backups; the restore steps go in `deploy/README.md`
B. No copy: after a loss, synced documents are fetched again and uploads are marked `damaged`; documented as a known limit of the hosted service
C. Hosted also runs Garage, on the hosted machine's encrypted volume, instead of Supabase Storage, and that volume is snapshotted daily with the machine
X. Other (please specify)

[Answer]: B

## Consolidated Summary Confirmation

- Local and self-hosted installs run Garage (AGPL-3.0, single Rust binary) in Compose as the S3-compatible store, on the private network, with its data and metadata on a named volume. A one-off init container applies the layout, creates the bucket and the access key at first start (Q1). Hosted uses Supabase Storage in the same EU project.
- `files.<install address>` (and `files.localhost` locally) is a new Caddy site that lets only signed `GET`/`HEAD` through to Garage.
- The Rust extraction tool is a member of a new root Cargo workspace, so the existing CI `rust` job switches on; it gains coverage (80% floor) and `cargo-deny`. The worker image gains a Rust build stage.
- The worker gets the keyring, object-store settings and a 1 GB memory limit; the hosted push address is the bare service address.
- Hosted files in Supabase Storage are not backed up (Supabase's backups hold only the database). After a loss, synced documents are fetched again and uploads are marked `damaged`; this is documented as a known limit of the hosted service. Self-hosters back up the Garage volume with their database (Q2).

Does this all look correct before I generate the artifact?

- Looks correct
- Request changes

[Answer]: Looks correct
