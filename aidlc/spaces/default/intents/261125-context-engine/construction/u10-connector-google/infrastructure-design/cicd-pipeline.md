# CI/CD Pipeline — U10 Google Workspace connector

U10 is a library in `@ce/connectors`, loaded by the existing `api` and `worker` images. It adds no job, image, container, volume, port, environment variable or secret to the pipeline (`../nfr-design/logical-components.md`). The existing pipeline is U1's, U2's and U8's (`.github/workflows/ci.yml`, `deploy.yml`, `release.yml`); this file lists only what changes for U10. No questions were needed: the NFR design settles every point.

## Build

- `connectors/package.json` gains `jose`, pinned to an exact version (no `^` or `~`), as `zod` already is (NFR12.9). `package-lock.json` is updated in the same pull request; the existing `npm ci` step installs from it, so a lockfile out of step fails CI.
- `jose` goes under `dependencies`, not `devDependencies`, because the images install with `--omit=dev`. The `api` and `worker` Dockerfiles already copy `connectors/src`; nothing changes there. The images grow only by `jose` (no dependencies of its own).
- `registry.ts` imports the Google connector statically, so a missing `jose` would stop `api` and `worker` from starting. The end-to-end job's `up --wait` and the deploy health check are the gates that catch it.
- The registry entry in `connectors/src/registry.ts` is the only place the kind is switched on (BR1.1).

## Tests in CI

| Existing CI step | U10 adds | Gate |
|---|---|---|
| `npm run lint` | The ESLint block for `connectors/src/google/**` (`../nfr-design/security-design.md`, Outbound calls): no global `fetch`, `XMLHttpRequest` or `WebSocket`; no `node:http(s)`, `net`, `tls`, `dgram` or `undici`; only `SignJWT` and `importPKCS8` from `jose`; U8's connector import ban kept | Any finding blocks the merge (NFR5.15) |
| `npm run typecheck` | Strict TypeScript over `connectors/src/google/` | An error blocks the merge (NFR12.7) |
| gitleaks | Nothing new to allow: the test service-account key is generated at test start with Node's `generateKeyPairSync`, and every fixture uses made-up domains, people and text (NFR11.2) | A finding blocks the merge |
| `npm test` (Vitest, tests first, 80% line coverage) | Connector tests with a fake `ctx.fetch` answering synthetic Google responses: every C4 operation, error mapping, limits (fake clock, large fixtures), the token cache, push secret checks, planted-marker leak tests, `globalThis.fetch` replaced by a throwing stub, the host recorder, the read-only scope check over the package's source, and a lint-fixture test proving the rule rejects a planted global `fetch` and `node:https` import. U8's `connectors/test/check.u8.test.ts` runs the start-up contract check over the registry, now including `google`. The BR5.7 change gets tests in U8's push-setup handler and push-service tests | A failing test blocks the merge. `vitest.config.ts` today sets the 80% floor overall and for `api`, `worker` and `web` only; U10 adds an 80% line threshold for `connectors/src/**`, so coverage below 80% in the connectors package blocks the merge too (NFR11.2) |
| `npm run check:connector-docs` | The BR5.7 contract change (functional spec, Contract changes) is written into the contract source, and `connectors/docs/connector-contract.md` is regenerated in the same pull request | A mismatch fails CI |
| `npm run check:isolation`, OpenAPI diff | Nothing: U10 adds no routes or tables | Unchanged |
| End-to-end (Compose) | Nothing: an end-to-end run would need a real Google Workspace, and no test calls Google (NFR11.2). U8's existing ingestion end-to-end test keeps covering the sync path with its test fixture kind | Unchanged |

No Google credential is stored in GitHub, and no CI step reaches Google.

## Deploy and release

- Unchanged. A merge to `main` builds the images and deploys them to our live copy; the deploy counts as done when the existing health check passes. A version tag on `main` publishes the versioned images for self-hosters.
- After deploy, Admins of our live copy can add a Google Workspace connection in Settings. Using it needs a Google Workspace with a service account and domain-wide delegation for exactly the BR1.4 scopes; that setup is the Admin's, guided by U19's help text, and is not part of the pipeline.

## Rollback

- Redeploy the previous image tag, as for any change. The previous images do not list the `google` kind, so a Google connection made after U10 cannot sync until the images are rolled forward again; U8 records that as a failure on that connection only, and other connections carry on (NFR10.9). Its sealed credentials and push state stay in U8's tables untouched, so rolling forward needs nothing extra.
- Drive channels opened before the rollback end at their own expiry (at most a week). Meanwhile their pushes reach U8's push route, which cannot verify them without the `google` kind, so no sync starts from them; nothing is read from Google until the images are rolled forward.

## Sources

- `../nfr-design/security-design.md`, `../nfr-design/logical-components.md`.
- `../nfr-requirements/tech-stack-decisions.md` (NFR11.2, NFR12.7 to NFR12.9).
- `../functional-design/functional-spec.md`.
- `inception/domain-design/components.md` and `inception/contract-design/contract-summary.md` (C4).
- `.github/workflows/ci.yml`, `.github/workflows/deploy.yml` (existing pipeline).
