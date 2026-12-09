# CI/CD Pipeline — U11 Microsoft 365 connector

U11 is a library in `@ce/connectors`, loaded by the existing `api` and `worker` images. It adds no job, image, container, volume, port, environment variable or secret to the pipeline. Its one infrastructure change is a database migration, `0019_push_pending.ts`, run by the existing `migrate` step (`../nfr-design/logical-components.md`). The existing pipeline is U1's, U2's and U8's (`.github/workflows/ci.yml`, `deploy.yml`, `release.yml`, `compose.yaml`, `deploy/README.md`), with U10's additions; this file lists only what changes for U11. No questions were needed: the NFR design settles every point.

## Build

- `connectors/package.json` gains `@azure/msal-node` and `html-to-text`, each pinned to an exact version (no `^` or `~`) under `dependencies`, because the images install with `--omit=dev` (NFR12.13, NFR12.14). `package-lock.json` is updated in the same pull request; `npm ci` installs from it, so a lockfile out of step fails CI. Code Generation's plan names both versions after checking their current releases, and checks that `@types/html-to-text` (a `devDependency`, exact pin) is needed.
- The `api` and `worker` Dockerfiles already copy `connectors/src`; nothing changes there. The `migrate` image already copies `db/src/migrations`, so `0019_push_pending.ts` ships with it.
- `registry.ts` imports the Microsoft connector statically, so a missing dependency stops `api` and `worker` from starting. The end-to-end job's `up --wait` and the deploy health check are the gates that catch it.
- The registry entry in `connectors/src/registry.ts` is the only place the kind is switched on (BR1.1).

## Tests in CI

| Existing CI step | U11 adds | Gate |
|---|---|---|
| `npm run lint` | The ESLint block for `connectors/src/microsoft/**` (`../nfr-design/security-design.md`, Outbound calls): no global `fetch`, `XMLHttpRequest` or `WebSocket`; no `node:http(s)`, `net`, `tls`, `dgram`, `undici` or `axios`; U8's connector import ban kept | Any finding blocks the merge (NFR5.22, U8 NFR5.9) |
| `npm run typecheck` | Strict TypeScript over `connectors/src/microsoft/` and the U8 changes | An error blocks the merge (NFR12.11) |
| gitleaks | Nothing new to allow: the test client secret is generated at test start, test tokens are built at test start from made-up claims, and every fixture uses made-up tenants, people and text (NFR11.4) | A finding blocks the merge |
| `npm test` (Vitest, tests first, 80% line coverage) | Connector tests with a fake `ctx.fetch` answering synthetic Graph and token responses: every C4 operation, the 403 fresh-token check, error mapping, limits (fake clock, large fixtures, the 200-conversation timing test), the token cache, push checks, planted-marker leak tests, `globalThis.fetch` replaced by a throwing stub, the host recorder, the no-`Write`-permission source test, and a lint-fixture test proving the rule rejects a planted global `fetch`. U8's `connectors/test/check.u8.test.ts` runs the start-up contract check with `microsoft-365` in the registry. The U8 changes get tests in U8's suites: pending push tokens (intake, service, route passing the query), raw-only documents (sync handler, extractor, policy) | A failing test blocks the merge. The existing 80% line threshold for `connectors/src/**`, `api/src/**` and `worker/src/**` in `vitest.config.ts` applies unchanged (NFR11.4) |
| Database tests (existing `db` project) | Migration `0019`: applies on top of `0018`; `ingestion_push_target` is dropped and recreated SECURITY DEFINER, callable by `ce_api` and not by PUBLIC; row-level security still isolates `push_subscriptions` by organisation | A failing test blocks the merge (NFR5.24, NFR14.1) |
| `npm run check:connector-docs` | The C4 changes (`verifyPush` gains `query`; `FetchedDocument` gains the raw-only form) are written into the contract source, and `connectors/docs/connector-contract.md` is regenerated in the same pull request | A mismatch fails CI |
| `npm run check:isolation` | Covers the changed `push_subscriptions` table as before | Unchanged gate |
| OpenAPI diff | Nothing: the push route's public shape is unchanged (it already answers a challenge or 202) | Unchanged |
| End-to-end (Compose) | Nothing new: an end-to-end run would need a real Microsoft 365 tenant, and no test calls Microsoft (NFR11.4). U8's existing ingestion end-to-end test keeps covering the sync path with its fixture kind, now over migration `0019` | Unchanged |

No Microsoft credential is stored in GitHub, and no CI step reaches Microsoft.

## Deploy and release

- Unchanged. A merge to `main` builds the images; `migrate` runs `0019` before `api` and `worker` start (`compose.yaml`, `service_completed_successfully`), and the deploy counts as done when the existing health check passes. A version tag on `main` publishes the versioned images for self-hosters, whose upgrade runs the same `migrate` step.
- `0019` only adds two nullable columns, drops a `NOT NULL` and recreates one function: no data is rewritten and existing rows keep working, so it runs in well under a second on any install.
- After deploy, Admins of our live copy can add a Microsoft 365 connection in Settings. Using it needs an app registration with admin consent for exactly the BR1.4 permissions, and for Teams scopes Microsoft's approval of the protected Teams APIs; that setup is the Global Administrator's, guided by U19's help text, and is not part of the pipeline.

## Rollback

- Redeploy the previous image tag without running the older `migrate`, as `deploy/README.md` already says ("Roll back without a migration": `--no-deps web api worker`). The previous code works on the `0019` schema: it selects the function's columns by name, writes `token_hash` on every `subscribed`, and ignores the new columns. A connection whose row holds only a pending token is treated by the older code as having no subscription, and its next plan subscribes afresh.
- The previous images do not list the `microsoft-365` kind, so a Microsoft connection made after U11 cannot sync until the images are rolled forward; U8 records that as a failure on that connection only, and other connections carry on (NFR10.10). Its sealed credentials and push state stay in U8's tables, so rolling forward needs nothing extra.
- Graph subscriptions made before the rollback end at their own expiry. Meanwhile their notifications reach U8's push route, which cannot verify them without the kind, so no sync starts from them.
- `0019` is not reversed on rollback. Should it ever have to be, the database is restored from backup as `deploy/README.md` describes.

## Sources

- `../nfr-design/security-design.md`, `../nfr-design/logical-components.md`.
- `../nfr-requirements/tech-stack-decisions.md` (NFR10.10, NFR11.4, NFR12.11, NFR12.13, NFR12.14); `../nfr-requirements/security-requirements.md` (NFR5.22, NFR5.24).
- `../functional-design/functional-spec.md`.
- `inception/domain-design/components.md` and `inception/contract-design/contract-summary.md` (C4).
- `.github/workflows/ci.yml`, `.github/workflows/deploy.yml`, `compose.yaml`, `deploy/README.md`, `vitest.config.ts` (existing pipeline).
- `../../u10-connector-google/infrastructure-design/cicd-pipeline.md` (pattern).
