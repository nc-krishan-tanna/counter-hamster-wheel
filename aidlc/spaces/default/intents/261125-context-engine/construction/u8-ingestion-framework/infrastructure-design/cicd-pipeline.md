# CI/CD Pipeline — U8 ingestion framework

U8 changes the existing GitHub Actions pipeline (`ci.yml`, `deploy.yml`, `release.yml`, `uptime.yml`) only where its new parts need it: the first Rust code, a new store container, new settings and new checks. The team practice is unchanged: tests first, 80% coverage, CI blocks the merge, deploy on merge to `main` with a health check, and rollback by redeploying the previous image tag. Answers are in `infrastructure-design-questions.md` (summary confirmed); the infrastructure is in `infrastructure-specification.md`.

## Stage to gate mapping

| Stage | Job and step | What U8 adds | Blocks the merge or deploy when |
|---|---|---|---|
| Format, lint, type check | `ci.yml` `checks` | ESLint rules for `connectors/**` (no storage, API, keyring or logger imports; no global `fetch`) and for `worker/src/ingestion/**` (no database imports) | Any rule fails |
| Secret scan | `checks` gitleaks | Nothing new; Garage secrets live only in `.env` | A secret is found |
| TypeScript tests | `checks` `npm test` | U8 unit and integration tests, with PostgreSQL and Garage testcontainers (`dxflrs/garage:v2.1.0`), the `test-fixture` connector, and the planted-marker log test. Coverage floor 80% lines (existing Vitest setting) | A test fails, or coverage falls under 80% |
| Contract docs | `checks` new step `npm run check:connector-docs` | Regenerates the connector contract documentation and compares it with the committed copy (BR1.3) | They differ |
| Isolation check | `checks` `npm run check:isolation` | Every new route, job type and the object-store prefix check (security design NFR14.1) | A route or job type has no isolation test, or a test fails |
| OpenAPI check | `checks` existing step | The new `/v1` routes in `api/openapi/v1.yaml`; additive only | A breaking change |
| Rust | `ci.yml` `rust` (switches on now that the root `Cargo.toml` workspace exists, with member `extract`) | `cargo fmt --check`, `cargo clippy -- -D warnings`, `cargo test`, then `cargo llvm-cov --fail-under-lines 80` and `cargo deny check` (licences, advisories, and the ban on networking crates in `extract/deny.toml`). Toolchain pinned in `rust-toolchain.toml`; `Cargo.lock` committed | Any step fails |
| End to end | `ci.yml` `end-to-end` | The CI `.env` gains the Garage secrets. The self-hosted shape starts `garage` and `garage-init`. New checks: an upload of a small PDF becomes an active source document, a `content.changed` job is queued, an Admin's raw link downloads through `files.localhost`, and an unsigned request to `files.localhost` gets 403. The hosted-shape run points the object store at a Garage container standing in for Supabase Storage, so CI needs no Supabase account | Any check fails |
| Images | `deploy.yml` "Publish images" | The worker image is built with a new first stage `FROM rust:<pinned>-bookworm AS extract` that builds `ce-extract` in release mode. The final stage copies only the binary to `/usr/local/bin/ce-extract`. The image keeps `USER node` and needs no Rust toolchain at run time | The build fails |
| Deploy (hosted) | `deploy.yml` | The required-keys check gains `OBJECT_STORE_ENDPOINT`, `OBJECT_STORE_PUBLIC_URL`, `OBJECT_STORE_REGION`, `OBJECT_STORE_BUCKET`, `OBJECT_STORE_ACCESS_KEY` and `OBJECT_STORE_SECRET_KEY` for `api` and `worker`, and `AI_KEY_ENCRYPTION_KEYS` for `worker`. The hosted `.env` values are set once by a tech lead with `deploy/set-env-key.sh`, from the Supabase project's S3 keys | A key is missing; the deploy stops before `up` |
| Health after deploy | `deploy.yml` existing `/healthz` and end-to-end check | Unchanged: the object store and connections are not part of readiness (C8) | The health check fails; the previous tag is redeployed |
| Release | `release.yml` | Unchanged: tags `web`, `api`, `worker` and `migrate`. Garage is a public image pinned by version in `compose.yaml`, so self-hosters get it with the release's Compose file | No successful deploy of the commit |
| Monitoring after deploy | `uptime.yml` | Reads the new `/alerts` lines; P1 and P2 fail the job and notify the tech leads | An alert is firing |

## Deployment strategy

- **Hosted.** As today: on merge to `main`, `deploy.yml` publishes images tagged with the commit, runs `migrate`, then `docker compose up -d --wait` on the hosted machine with `compose.yaml` and `compose.hosted.yaml` (recreate per service, health-gated). `compose.hosted.yaml` disables `garage` and `garage-init` with the `selfhosted` profile, as it already does for `postgres`, and adds no Caddy `files.` site.
- **Self-hosted.** The release's `compose.yaml` adds `garage`, `garage-init`, the `garage_data` and `garage_init` volumes, and the `files.` site. Upgrade notes in `deploy/README.md` say:
  - add a DNS record for `files.<install address>` pointing at the same machine;
  - run `set-env-key.sh` for `GARAGE_RPC_SECRET` and `GARAGE_ADMIN_TOKEN`;
  - give the worker `AI_KEY_ENCRYPTION_KEYS`.
  `docker compose up -d` then creates the bucket and key on first start.

## Migrations and rollback

- **Database.** One additive migration (new tables, functions and grants; no change to existing tables), so the previous release's images run on the migrated database. Rolling back redeploys the previous tag only, as today; the previous release's `migrate` never runs. New tables stay empty and unused.
- **Object store.** Rolling back leaves the bucket and its objects in place. They are not read by the previous release and are picked up again by the next forward deploy.
- **Re-seal.** `migrate`'s key re-seal step now also covers the two new sealed columns. On rollback, the previous `migrate` does not touch them, and they stay sealed with the current keyring, which the previous release also reads.

## Secrets in CI/CD

- **CI.** The end-to-end job generates throwaway Garage secrets, keyring and passwords into its `.env` at run time, as it does today; nothing is stored in the repository.
- **Hosted.** The Supabase S3 keys and the keyring are set once on the hosted machine with `set-env-key.sh` (values read from standard input, file mode 600). GitHub holds only the existing SSH deploy key and known-hosts entry.
- **Self-hosted.** Garage creates the access key itself in `garage-init`. It is shared with `api` and `worker` through the `garage_init` volume, never printed or logged.

## Known limit recorded in the docs

Hosted files are not backed up (Q2). `deploy/README.md` states that after a storage loss, synced documents are fetched again and uploads must be uploaded again.

## Sources

- `infrastructure-design-questions.md` Q1, Q2; `infrastructure-specification.md`; `monitoring-design.md`.
- `../nfr-design/security-design.md` (lint rules, extraction sandbox, cargo-deny), `../nfr-design/logical-components.md`.
- `../nfr-requirements/tech-stack-decisions.md` NFR11.1, NFR12.3.
- `aidlc/spaces/default/memory/team.md` Testing Posture, Deployment, Code Style.
- Existing pipeline: `.github/workflows/ci.yml`, `deploy.yml`, `release.yml`, `uptime.yml`; `deploy/set-env-key.sh`.
