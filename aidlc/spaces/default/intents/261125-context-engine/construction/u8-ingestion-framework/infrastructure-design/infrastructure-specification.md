# Infrastructure Specification — U8 ingestion framework

U8 adds an object store, a Caddy site for raw downloads, a Rust build stage and new worker settings to the existing container setup. Answers are in `infrastructure-design-questions.md` (summary confirmed). Designs are in `../nfr-design/` (security, performance, scalability, reliability, observability and logical components); workflows are in `../functional-design/functional-spec.md`; components in `inception/domain-design/components.md` (Ingestion); contracts in `inception/contract-design/contract-summary.md`.

## Deployment

| Facet | Choice | Rationale |
|---|---|---|
| Compute model | No new application container: U8 code runs in `api` and `worker`. One new store container (`garage`) and one one-off init container (`garage-init`) in the local and self-hosted shapes | Modular monolith (units generation Q3); NFR12 containers only |
| Object store, local and self-hosted | Garage `dxflrs/garage:v2.1.0` (pinned), single node, replication factor 1, path-style S3 API on port 3900, region `garage`; data and metadata on the named volume `garage_data` | Infrastructure design Q1; small, built for self-hosting |
| Object store, hosted | Supabase Storage through its S3 endpoint, in the same EU Supabase project as the database; one private bucket `context-engine` | NFR requirements Q4; NFR15 data location |
| First start (self-hosted) | `garage-init` runs once after `garage` is healthy. It applies the single-node layout, creates the bucket, creates one access key, and grants that key read and write on the bucket only. It writes the key to the `garage_init` volume, from which `api` and `worker` read `OBJECT_STORE_ACCESS_KEY` and `OBJECT_STORE_SECRET_KEY` at start-up. Re-running it changes nothing | No manual setup; secrets never in the repository |
| Networking | `garage` sits on the Compose private network only; no published port. `api` and `worker` reach it at `http://garage:3900`. Caddy proxies the new `files.<install address>` site to it (below) | NFR5.10, NFR5.11 |
| Raw downloads (self-hosted) | New Caddy site block `files.{$SITE_ADDRESS}` (local: `files.localhost`). It matches `method GET HEAD` plus `query X-Amz-Signature=*`, reverse-proxies to `garage:3900` with `Host` kept, and answers 403 to everything else. Caddy gets the certificate automatically, as for the main address | NFR design Q1, Q5 |
| Raw downloads (hosted) | Presigned links point at Supabase Storage's own S3 address; no Caddy change in the hosted shape | NFR design Q5 |
| Push address | Self-hosted: `https://<install address>/v1/connector-push/<token>` through the existing routes. Hosted: the bare service address, because the route finds the organisation from the token. Webhook push is offered only when `PUBLIC_BASE_DOMAIN` (hosted) or `SITE_ADDRESS` is a public name, not `*.localhost` | Functional design BR3.2 |
| Storage strategy | Text and raw files in the bucket under `<organisationId>/...`; rows in PostgreSQL. Incomplete multipart uploads aborted after 1 day (bucket lifecycle rule on Supabase; Garage's own clean-up of unfinished uploads) | Reliability design NFR10.2 |
| Backups | Self-hosted: `deploy/README.md` gains a "Back up and restore stored files" section: stop the `garage` container (or take a volume snapshot), copy `garage_data` alongside the database dump, and restore both together. Hosted: no file backup (Q2). Supabase's backups hold only the database; after a loss, synced documents are fetched again and uploads become `damaged` (reliability design). This is documented in `deploy/README.md` as a known limit of the hosted service | Q2; NFR10.7 |
| Environments | Local (Compose, `files.localhost`), CI (Compose in the end-to-end job, Garage testcontainer in unit tests), hosted (Supabase Storage). Same images everywhere | Environment parity |
| IaC approach | Compose files (`compose.yaml`, `compose.hosted.yaml`), the Caddyfiles and the worker Dockerfile, as for U1 to U7; no cloud IaC | Existing practice; NFR12 |
| Resource sizing | `worker` `mem_limit` from 256 MB to 1 GB (one extraction up to 512 MB beside Node). `garage` `mem_limit` 256 MB. `api` unchanged at 512 MB. Tuned in U20 | NFR requirements Q3 |

## Infrastructure Services

| Service | Role | Configuration | Notes |
|---|---|---|---|
| PostgreSQL (existing) | database | New tables `connector_kinds`, `connections`, `push_subscriptions`, `source_documents`, `source_document_versions`, `sync_runs`, `connector_kind_breakers`; row-level security on the organisation-scoped five; two `SECURITY DEFINER` functions (`ingestion_push_target`, `ingestion_account_taken`); grants for `ce_api`; one migration | Security design NFR14.1 |
| pg-boss job queue (existing, C3) | queue | New job types `connection.sync`, `connection.push-setup`, `connection.listen`, `upload.process` (worker) and `source.remove-content`, `source.purge-raw`, `source.retention`, `source.orphan-cleanup` (api); no queue interface change | Scalability design run guard |
| `rate_limit_counters` (existing) | store | New rules `connectorPushIp`, `connectorPushToken`, `connectorKindFailures`; hourly clean-up of old rows | Security design push intake |
| Garage (new, self-hosted) | object store | Bucket `context-engine`, one key limited to it, private network only, `garage_data` volume, `mem_limit` 256 MB, health check on the admin `/health` endpoint | Q1 |
| Supabase Storage (new, hosted) | object store | Private bucket `context-engine`, S3 access key pair from the Supabase project, EU region | NFR requirements Q4, NFR15 |
| Caddy (existing `web`) | load-balancer / proxy | New site block `files.<address>` (signed GET and HEAD only); the push route is served by the existing `/v1/*` routes | Q5 |
| Install keyring (existing) | secrets | `AI_KEY_ENCRYPTION_KEYS` now also given to `worker`; `migrate`'s re-seal step covers `connections.sealed_credentials` and `push_subscriptions.sealed_secret` | Security design NFR5.3 |

### New settings

| Setting | `api` | `worker` | Notes |
|---|---|---|---|
| `OBJECT_STORE_ENDPOINT` | yes | yes | `http://garage:3900` self-hosted; Supabase S3 endpoint hosted |
| `OBJECT_STORE_PUBLIC_URL` | yes | no | `https://files.<address>` self-hosted; Supabase S3 endpoint hosted |
| `OBJECT_STORE_REGION`, `OBJECT_STORE_BUCKET` | yes | yes | `garage` and `context-engine` by default |
| `OBJECT_STORE_ACCESS_KEY`, `OBJECT_STORE_SECRET_KEY` (or `OBJECT_STORE_CREDENTIALS_FILE`) | yes | yes | Hosted: the two keys from `.env`. Self-hosted: `OBJECT_STORE_CREDENTIALS_FILE=/run/garage-init/credentials.json` on the read-only mounted `garage_init` volume, read once at start-up; `api` and `worker` wait for `garage-init` to complete. Never committed |
| `GARAGE_RPC_SECRET`, `GARAGE_ADMIN_TOKEN` | no | no | `garage` and `garage-init` only; generated into `.env` by `deploy/set-env-key.sh`, as other secrets are |
| `AI_KEY_ENCRYPTION_KEYS` | yes (existing) | yes (new) | Same value |
| `INGESTION_SYNC_CONCURRENCY`, `INGESTION_UPLOAD_CONCURRENCY`, `INGESTION_LISTENER_SLOTS`, `INGESTION_PAGE_SIZE` | no | yes | Defaults 4, 2, 4, 100 |

A missing or invalid object-store setting stops `api` and `worker` at start-up with the setting's name, as `config.ts` already does for other settings. The deploy image check in `deploy.yml` gains the new required keys by name.

## Shared Infrastructure

| Shared Resource | Owner Unit | Consumer Units | Access Boundary |
|---|---|---|---|
| Object store bucket `context-engine` | U8 | U9 (reads text through U8's internal routes and the returned key), U10 to U13 (only through U8; connectors never touch the store) | One install key; keys prefixed by organisation; only U8's `ObjectStore` interface writes |
| `connector_kinds` and the connector registry `@ce/connectors` | U8 | U10 to U13 add their connectors to it | Registry entries checked against the contract at start-up |
| `files.<address>` Caddy site | U8 | U19 (Settings links to raw downloads) | Signed GET and HEAD only |

## Sources

- `infrastructure-design-questions.md` Q1, Q2.
- `../nfr-design/security-design.md`, `performance-design.md`, `scalability-design.md`, `reliability-design.md`, `observability-design.md`, `logical-components.md`.
- `../functional-design/functional-spec.md` W4 to W10.
- `inception/domain-design/components.md` (Ingestion: object store, queue).
- `inception/contract-design/contract-summary.md` C3, C4, C8.
- Existing setup: `compose.yaml`, `compose.hosted.yaml`, `deploy/Caddyfile`, `deploy/Caddyfile.hosted`, `deploy/README.md`, `worker/Dockerfile`.
