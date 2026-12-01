# Infrastructure Specification — U2 identity, admin and organisations

U2 adds no container, host or database. It runs inside U1's `api` and `worker` on the two shapes U1 designed (`../../u1-walking-skeleton/infrastructure-design/infrastructure-specification.md`): self-hosted Docker Compose with a `postgres` container, and the hosted service on one EU virtual machine with Supabase PostgreSQL in the same EU region. This file lists only what U2 adds or changes. Logical components are in `../nfr-design/logical-components.md`; security patterns in `../nfr-design/security-design.md`. Answers: `infrastructure-design-questions.md` Q1 and its confirmed summary.

## Deployment

| Facet | Choice | Rationale |
|---|---|---|
| Compute model | No change: U2's code runs in `api` (request pipeline, Better Auth for organisations and operators, Tenancy, admin routes) and `worker` (the `email.send` handler) | `logical-components.md`; NFR10.5 (no extra service has to be up) |
| Install mode | Setting `INSTALL_MODE` = `self-hosted` (default) or `hosted`. Hosted mode turns on sign-up at the bare address and the operator console; self-hosted answers `404` for both and refuses a second organisation (BR6.8) | Same images for both ways the product is offered (FR13.1, FR14.6) |
| Addresses: hosted | Bare `<service address>`: sign-up and the shared sign-in return address. `operator.<service address>`: the operator console and operator sign-in. `{org}.<service address>`: each organisation. All covered by U1's wildcard DNS record and certificate; `operator` is on the reserved address list (BR6.1) | No new DNS or certificate work |
| Addresses: self-hosted | The install's one address, as in U1 | — |
| Single sign-on return (Q1) | Google and Microsoft each have one registered return address on the bare service address, `https://<service address>/api/auth/callback/<provider>`. Better Auth's OAuth proxy plugin carries the organisation's address through the provider round trip and hands the signed result to `{org}.<service address>`, where the organisation's own session cookie is set. A self-hosted install registers its one address directly and does not use the proxy | Google accepts no wildcard return address; one registration per provider, nothing to do per new organisation |
| Networking | No change: only Caddy's 80 and 443 are public. Outbound from `api`: Google and Microsoft sign-in endpoints. Outbound from `worker`: the mail provider's HTTPS API. Caddy sets the forwarded-for header; `api` trusts it only from the private Compose network (`security-design.md`, step 1) | NFR5.1 of U1; review R-05 of NFR Requirements |
| Storage | No new store. U2's tables (invitations, groups, service accounts, chat links, settings, Admin activity, status changes, support sessions and log, rate-limit counters, the operator instance's Better Auth tables) are created by `migrate` in the same database | Stateless containers (NFR4.1) |
| Environments | No change: local Compose, ephemeral CI stack, the hosted live copy | Team deployment practice |
| IaC approach | In the repository: the new role in `deploy/bootstrap-supabase.sql` and in the self-hosted `postgres` init script; the new settings and secrets in `.env.example` (names only); the operator site and bare-address callback routes in the `Caddyfile` for `web-hosted`. By hand, written in `deploy/README.md`: the Google and Microsoft app registrations, the mail provider account and its sending-domain DNS records (SPF, DKIM) | Everything that changes per release is code; one-off third-party registrations are documented steps, as in U1 |
| Resource sizing | No change from U1 (2 vCPU, 4 GB VM); U2's per-request check is one indexed query (NFR2.1). U20's load check covers it | `performance-design.md` |

## Infrastructure Services

| Service | Role | Configuration | Notes |
|---|---|---|---|
| PostgreSQL (both shapes) | database | **Role created by an idempotent upgrade script, not only at first start.** `deploy/upgrade-u2.sql` creates `ce_system` if it does not exist (password from a psql variable, never in the file) and is safe to run again. It runs on every shape before the first U2 deploy: hosted, once in Supabase's SQL editor as `postgres`; self-hosted, `docker compose run --rm postgres-admin psql -v system_password=... -f /deploy/upgrade-u2.sql` (documented in `deploy/README.md` and the release notes). The self-hosted `postgres` init script includes the same file, so new installs get it at first start. `migrate` checks at start that `ce_system` exists and, if not, stops before changing anything with a message naming `deploy/upgrade-u2.sql`. New role `ce_system`: login, no `BYPASSRLS`, owns nothing. `SECURITY DEFINER` functions owned by `ce_migrate` give it exactly Tenancy's cross-organisation lookups (`email_in_use_elsewhere`, `organisation_for_chat_workspace`, `workspace_linked_elsewhere`, `active_organisations`, `support_session_check`), each returning a boolean or ids; `EXECUTE` granted only to `ce_system`. `ce_api` gets `SELECT, INSERT` only on `admin_activity`, `organisation_status_changes` and `support_access_entries`, plus a trigger that refuses `UPDATE` and `DELETE` for every role except `ce_migrate` | NFR14.2, NFR9.1. Created in `deploy/bootstrap-supabase.sql` (hosted, once, as Supabase's `postgres`) and the `postgres` init script (self-hosted). A migration test checks `ce_system` can call only these functions |
| Supabase (hosted) | database | No new settings; the new role connects through the session pooler like the others. Daily backups in the same EU region, kept 7 days (U1) | Covers AC7.7.2 and NFR15 |
| Mail provider (HTTPS API) | email | One account for the hosted service; self-hosters use their own account with the same provider. Sending domain verified with SPF and DKIM. Called only by `worker`, 10-second timeout, retries through the job queue | Q2 of NFR Requirements; `reliability-design.md` NFR10.2 |
| Google sign-in | identity provider | One OAuth client (web application), return address on the bare service address; consent screen "external", scopes `openid email profile` | Q1 |
| Microsoft Entra sign-in | identity provider | One app registration, "any organisational directory" (multi-tenant), return address on the bare service address | NFR5.4 |
| Caddy (`web-hosted`) | load-balancer, TLS | Adds a site block for `operator.<service address>` that routes `/operator`, `/api/operator-auth` to `api`; the bare-address block also routes `/api/auth/callback/*` to `api`. Self-hosted `web` gets no operator block | Operator routes exist only on the hosted copy |
| Secrets | secrets | Added to `.env` (hosted: `/opt/context-engine/.env`, mode 600): `BETTER_AUTH_OPERATOR_SECRET`, `DATABASE_URL_SYSTEM`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`, `MAIL_PROVIDER_API_KEY`, `MAIL_FROM_ADDRESS`. Plain settings: `INSTALL_MODE`, `HOSTING_REGION` (hosted only), `OPERATOR_BASE_ADDRESS`. Google and Microsoft are optional; when their ids are absent, those sign-in buttons are hidden and the providers are not registered. `api` refuses to start when a required value is missing, naming the key | No secret in the repository, an image or a log (project rule) |

## Shared Infrastructure

| Shared Resource | Owner Unit | Consumer Units | Access Boundary |
|---|---|---|---|
| `Access` interface and request pipeline | U2 | Every unit in `api` | Imported only through U2's module `index` (lint rule, C7) |
| `ce_system` role and its functions | U2 (Tenancy) | U2 only; U1's scheduler calls `Access.activeOrganisations()`, not the role | The system connection is importable only inside Tenancy (lint rule) |
| Isolation test harness `test/isolation/` | U2 | Every unit adding a route, tool, job type or export | CI fails on any entry without a test |
| `email.send` job type and `Mailer` | U2 | U7 may send notification emails through it later | Payload holds ids only |
| Hosted VM, Supabase, CI, deploy job | U1 | U2 and every unit | As in U1 |

## Sources
- `../nfr-design/` (security, performance, scalability, reliability, observability designs; logical components).
- `../functional-design/functional-spec.md`; `inception/domain-design/components.md` (Tenancy, IdentityAccess, OrgSettings).
- `inception/contract-design/contract-summary.md` (C1 organisations, C3, C7, C9).
- `../../u1-walking-skeleton/infrastructure-design/infrastructure-specification.md`.
- `infrastructure-design-questions.md` Q1 and summary.
