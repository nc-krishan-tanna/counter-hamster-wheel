# CI/CD Pipeline — U2 identity, admin and organisations

U2 uses U1's pipeline (`.github/workflows/ci.yml`, `deploy.yml`, `release.yml`, `uptime.yml`): pull request checks, squash-merge to `main` after a tech lead's approval, images to GitHub Container Registry, deploy to the hosted live copy on every merge, a health check that must pass, and release tags for other organisations' images. This file lists what U2 adds.

## Stage to gate

| Stage | What U2 adds | Gate |
|---|---|---|
| Lint and type check | Lint rules: imports of `Access` only through U2's module `index`; the `ce_system` connection importable only inside Tenancy | Any failure blocks the pull request |
| Unit tests (Vitest, tests first) | U2's unit tests; 80% line floor (team practice) | Failure or coverage below 80% blocks |
| Integration tests (Compose stack in CI) | Sign-in tests against stubbed Google, Microsoft (an OAuth stub container in the CI Compose file only) and a stub `Mailer`; rate-limit, lockout and refusal-timing tests; erasure test; `ce_system` grant test; insert-only table tests | Failure blocks |
| Isolation harness | `test/isolation/` reads `api/openapi/v1.yaml`, the MCP tool list and the job-type list and fails when an entry has no isolation test; it also fails when a route has no route class (`security-design.md`) | Failure blocks; a new route without both cannot merge |
| Secret scan | U1's scanner; U2 adds the new secret names to its rules | Any finding blocks |
| Build images | No new image; `web-hosted` picks up the operator site block | — |
| Migrate | `migrate` creates U2's tables, policies, grants, functions and triggers; it runs before `api` and `worker` start, as in U1. Migrations are additive only (new tables, columns and functions), so the previous `api` image still runs against the new schema during rollback | Migrate failure stops the deploy before `api` changes |
| Deploy (hosted, on merge) | Unchanged mechanism (SSH, pull images by SHA, `compose up`) | — |
| Health check after deploy | Adds: password sign-in to the test organisation through its address returns a session; `GET /v1/me` with it returns the test person and role; `GET /v1/organisation` shows the hosting region | Failure fails the deploy job and triggers rollback |

## First deploy of U2 to an existing copy

U2 needs a new database role and new `.env` values that only a person with access can add, so its first deploy has a fixed order:

1. Before the U2 pull request is merged, a tech lead runs `deploy/upgrade-u2.sql` on the live copy (Supabase SQL editor) and adds the new values to `/opt/context-engine/.env`: `BETTER_AUTH_OPERATOR_SECRET`, `DATABASE_URL_SYSTEM`, `MAIL_PROVIDER_API_KEY`, `MAIL_FROM_ADDRESS`, `INSTALL_MODE=hosted`, `HOSTING_REGION`, `OPERATOR_BASE_ADDRESS`, and the optional Google and Microsoft values. The pull request description carries this checklist, and the reviewing tech lead confirms it before approving.
2. The deploy job gains a **preflight** step before it changes the running copy: over SSH it runs `docker compose run --rm migrate --check`, which verifies that every required `.env` key is present (by name, never printing values) and that `ce_system` exists. If either is missing, the job fails with the missing names and the running copy is untouched, so nothing needs rolling back.
3. Only then does the deploy pull the new images, run `migrate`, and start `api` and `worker`, followed by the health check.

The same `migrate --check` runs first in every later deploy, so a future unit that adds a required key gets the same protection.

## Deployment strategy and rollback

Recreate on the single VM, as in U1: `compose up` replaces `api` and `worker`; sessions survive because they are in the database. Rollback: redeploy the previous image tag (team practice); because U2's migrations are additive, the previous image runs against the newer schema. A migration that cannot be additive (none in U2) would need its own two-step plan.

## Secrets in CI/CD

CI never holds real Google, Microsoft or mail provider credentials: the integration stack uses stubs and generated test secrets. The deploy job holds only what U1 gave it (SSH key, host key, and the `SEED_E2E_*` test passwords and tokens); the new password sign-in check reuses `SEED_E2E_A_OWNER_PASSWORD`, so no new secret is added. Production values live only in the VM's `.env`.

## Self-hosted releases

On a version tag, U1's release workflow publishes `web`, `api`, `worker` and `migrate`. U2 adds to the release notes and `deploy/README.md`: an "Upgrading" section saying to run `deploy/upgrade-u2.sql` and add the new settings before starting the new version (a self-hosted upgrade that skips it stops at `migrate --check` with the missing names, leaving data untouched), the new settings and secrets, how to register the install's one address with Google and Microsoft (optional), and the mail provider setup.

## Sources
- `../../u1-walking-skeleton/infrastructure-design/infrastructure-specification.md`; `.github/workflows/`.
- `../nfr-design/security-design.md` (route classes, lint rules, isolation harness), `../nfr-design/reliability-design.md`.
- Team practices (`team.md`: Way of Working, Testing Posture, Deployment).
