# Logical Components — U8 ingestion framework

Where each NFR design applies, for Infrastructure Design. Answers are in `nfr-design-questions.md` (summary confirmed); designs in the other documents of this folder; workflows in `../functional-design/functional-spec.md`.

## Components

| Component | Lives in | Responsibility | Failure domain and blast radius |
|---|---|---|---|
| Connections API | `api/src/ingestion/` | Connection routes, scope options, Sync now, `GET /connections` with health and breaker flag | `api` request; one Admin's request fails |
| Upload intake | `api/src/ingestion/` | `POST /uploads`: role check, streaming, type sniffing, row and job | One upload |
| Source document reads | `api/src/ingestion/` | Metadata visibility, presigned raw links | One request |
| Push intake | `api/src/ingestion/` | Token lookup, rate limits, `verifyPush`, enqueue | One push; never affects syncs already queued |
| Scheduler timer | `api/src/ingestion/` | Due syncs, push renewals, text expiry, daily jobs | Delayed syncs if every `api` copy is down |
| Ingestion internal routes | `api/src/ingestion/` | Sync start, page check, page commit, finish, push record, upload result, U9 version reads | One sync or upload |
| Health and breaker | `api/src/ingestion/` | BR4.1, notifications, per-kind breaker | One connection, or one kind for 5 minutes |
| Content removal jobs | `api/src/ingestion/` on `api`'s job runner | Remove, purge, retention, orphan cleanup | One organisation's job; retried, then dead-lettered |
| Sync handler | `worker/src/ingestion/` | `connection.sync`: credentials, connector calls, hashing, object writes, internal route calls | One connection |
| Push-setup and listener handler | `worker/src/ingestion/` | `connection.push-setup`, `connection.listen` | One connection's push; falls back to checks |
| Upload processor | `worker/src/ingestion/` | `upload.process`: download, spawn `ce-extract`, report | One upload |
| Extraction tool `ce-extract` | top-level `extract/` (Rust), built into the worker image | Text from PDF and Office files, limits enforced | One child process |
| Connector registry and contract | `connectors/` (`@ce/connectors`), used by `api` and `worker` | Contract types and schemas, start-up check, registry list, `test-fixture`, generated docs | One kind refused at start-up |
| Object store | MinIO-compatible container (self-hosted), Supabase Storage (hosted) | Text, raw files, uploads | All syncs and uploads (passing failures); nothing else |
| PostgreSQL | Existing | U8 tables, job queue, rate-limit counters, breaker table | Whole product (existing) |

## Shared resources

- **Job queue (C3).**
  - New job types: `connection.sync`, `connection.push-setup`, `connection.listen`, `upload.process`, `source.remove-content`, `source.purge-raw`, `source.retention` and `source.orphan-cleanup`.
  - Separate runner instances per type stop one type from starving others (`performance-design.md`); one sync per connection is enforced by the run guard on the connection row, not by queue keys (`scalability-design.md`). The queue interface is unchanged.
- **`rate_limit_counters`.** Push limits and breaker counting.
- **Install keyring (`AI_KEY_ENCRYPTION_KEYS`).** Now also in the worker's environment.
- **Notify (U7).** Called by `api` only.

## Infrastructure Design needs to add

- The object store container in `compose.yaml` (local and self-hosted; the hosted shape points at Supabase Storage instead), with its data volume, the bucket created at start-up, and the backup steps in `deploy/README.md`. The licence and image choice is open (tech-stack risk).
- A Caddy site block for `files.<install address>` (Q5): signed `GET`/`HEAD` only, proxied to the store with `Host` kept. The hosted shape uses Supabase Storage's address instead.
- Environment for `api` and `worker`:
  - `OBJECT_STORE_ENDPOINT`, `OBJECT_STORE_PUBLIC_URL`, `OBJECT_STORE_BUCKET`, `OBJECT_STORE_ACCESS_KEY` and `OBJECT_STORE_SECRET_KEY`;
  - `AI_KEY_ENCRYPTION_KEYS` for the worker;
  - the `INGESTION_*` tuning settings.
- A Rust build stage in the worker Dockerfile for `extract/`, and Rust lint, format, test and coverage steps plus `cargo-deny` in CI.
- The public push address: the existing `PUBLIC_BASE_DOMAIN` decides whether webhook push is offered.

## Sources

- `nfr-design-questions.md` Q1 to Q5.
- `security-design.md`, `performance-design.md`, `scalability-design.md`, `reliability-design.md`, `observability-design.md`.
- `../nfr-requirements/tech-stack-decisions.md`.
