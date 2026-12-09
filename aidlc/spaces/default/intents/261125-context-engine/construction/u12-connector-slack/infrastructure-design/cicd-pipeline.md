# CI/CD Pipeline — U12 Slack connector

U12 is a library in `@ce/connectors`, loaded by the existing `api` and `worker` images. It adds no job, image, container, volume, port, environment variable, secret or dependency to the pipeline. Its one infrastructure change is a database migration, `0020_push_changes.ts`, run by the existing `migrate` step (`../nfr-design/logical-components.md`). The existing pipeline is U1's, U2's and U8's (`.github/workflows/ci.yml`, `deploy.yml`, `release.yml`, `compose.yaml`, `deploy/README.md`), with U10's and U11's additions; this file lists only what changes for U12. No questions were needed: the NFR design settles every point.

## Build

- No new dependency: U12 uses zod, `node:crypto` and Vitest, which the project already has (NFR12.18, NFR12.19). `package.json` and `package-lock.json` do not change.
- The `api` and `worker` Dockerfiles already copy `connectors/src`; the `migrate` image already copies `db/src/migrations`, so `0020_push_changes.ts` ships with it.
- `connectors/docs/slack-app-manifest.json` is documentation for Admins, read by a test; it is not copied into any image.
- The registry entry in `connectors/src/registry.ts` is the only place the kind is switched on (BR1.1, NFR12.17). The end-to-end job's `up --wait` and the deploy health check catch a kind that fails U8's start-up contract check.

## Tests in CI

| Existing CI step | U12 adds | Gate |
|---|---|---|
| `npm run lint` | The ESLint block for `connectors/src/slack/**` (`../nfr-design/security-design.md`, Outbound calls): no global `fetch`, `XMLHttpRequest` or `WebSocket`; no `node:http(s)`, `net`, `tls`, `dgram`, `undici` or `@slack/*`; U8's connector import ban kept | Any finding blocks the merge (NFR5.29, U8 NFR5.9) |
| `npm run typecheck` | Strict TypeScript over `connectors/src/slack/`, the typed Slack method allow-list, and the U8 changes | An error blocks the merge (NFR12.17, NFR12.18) |
| gitleaks | Nothing new to allow: the test signing secret is generated at test start, test bot tokens are made-up `xoxb-` strings built at test start, and every fixture uses made-up workspaces, channels, people and messages (NFR11.5) | A finding blocks the merge |
| `npm test` (Vitest, tests first, 80% line coverage) | Connector tests with a fake `ctx.fetch` answering synthetic Slack responses: every C4 operation; the `x-oauth-scopes` permission check; error mapping; limits (fake clock, large fixtures); event signature, age and challenge checks (fake timers); `D` channel ids refused; planted-marker leak tests for the token, secret and content; `globalThis.fetch` replaced by a throwing stub; the request recorder asserting the methods requested equal the allow-list and every origin is `https://slack.com`; the manifest file matching `REQUIRED_PERMISSIONS`; a lint-fixture test proving the rule rejects a planted global `fetch`. U8's `connectors/test/check.u8.test.ts` runs the start-up contract check with `slack` in the registry and the new `pushSetup` and `changes` fields. The U8 changes get tests in U8's suites: the 600 limit for `pushSetup: 'manual'` kinds and 60 for others; the pending store (chosen-scope filter, 1,000 cap and counter, push during a running sync, failed run keeps rows, row replaced after the claim survives); the sync run applying changes through api's internal ingestion routes the worker uses; the push-to-run target with a fake clock (NFR1.4) | A failing test blocks the merge. The existing 80% line threshold for `connectors/src/**`, `api/src/**` and `worker/src/**` in `vitest.config.ts` applies unchanged (NFR11.5) |
| Database tests (existing `db` project) | Migration `0020`: applies on top of `0019`; `push_pending_changes` has the organisation column and U8's row-level policy, so organisation A cannot read or write B's rows; the unique key on connection and external id; removing a connection removes its rows | A failing test blocks the merge (NFR12.22, NFR14.1) |
| `npm run check:connector-docs` | The C4 changes (manifest `pushSetup`; `PushVerification.changes`) are written into the contract source, and `connectors/docs/connector-contract.md` is regenerated in the same pull request | A mismatch fails CI |
| `npm run check:isolation` | Covers the new `push_pending_changes` table | A table without the policy fails CI |
| OpenAPI diff | Nothing: the push route's public shape is unchanged (it already answers a challenge, 202, 401 or 429) | Unchanged |
| End-to-end (Compose) | Nothing new: an end-to-end run would need a real Slack workspace, and no test calls Slack (NFR11.5). U8's existing ingestion end-to-end test keeps covering the sync path with its fixture kind, now over migration `0020` | Unchanged |

No Slack credential is stored in GitHub, and no CI step reaches Slack.

## Deploy and release

- Unchanged. A merge to `main` builds the images; `migrate` runs `0020` before `api` and `worker` start (`compose.yaml`, `service_completed_successfully`), and the deploy counts as done when the existing health check passes. A version tag on `main` publishes the versioned images for self-hosters, whose upgrade runs the same `migrate` step.
- `0020` only creates an empty table with its policy and grants: no data is rewritten, so it runs in well under a second on any install.
- The two loss signals (`ingestion_push_changes_dropped_total{kind}` and the existing `pushRejected{reason: 'rate-limited'}`) are added to U8's existing in-app alert rules in `api/src/alerts.ts`, tested in `api/test/alerts.u8.test.ts` (NFR13.12). No external monitoring changes.
- After deploy, Admins of our live copy can add a Slack connection in Settings. Using it needs a Slack app created from the published manifest and installed in one workspace, and for instant events the push address pasted into the app's Event Subscriptions page; that setup is the Admin's, guided by U19's help text, and is not part of the pipeline.

## Rollback

- Redeploy the previous image tag without running the older `migrate`, as `deploy/README.md` already says ("Roll back without a migration"). The previous code never reads or writes `push_pending_changes`, so it works on the `0020` schema; pending rows left in the table are applied when the images are rolled forward, or are harmless if they never are.
- The previous images do not list the `slack` kind, so a Slack connection made after U12 cannot sync until the images are rolled forward; U8 records that as a failure on that connection only, and other connections carry on (NFR10.11). Slack events reaching the push route meanwhile cannot be verified without the kind, so no sync starts from them; Slack retries and then drops them, and U19's help covers re-enabling delivery if Slack disables it.
- `0020` is not reversed on rollback. Should it ever have to be, the database is restored from backup as `deploy/README.md` describes.

## Sources

- `../nfr-design/security-design.md`, `../nfr-design/logical-components.md`.
- `../nfr-requirements/tech-stack-decisions.md` (NFR1.4, NFR10.11, NFR11.5, NFR12.17 to NFR12.22, NFR13.12); `../nfr-requirements/security-requirements.md` (NFR5.27 to NFR5.32).
- `../functional-design/functional-spec.md`.
- `inception/domain-design/components.md` and `inception/contract-design/contract-summary.md` (C4).
- `.github/workflows/ci.yml`, `.github/workflows/deploy.yml`, `compose.yaml`, `deploy/README.md`, `vitest.config.ts`, `api/src/alerts.ts` (existing pipeline).
- `../../u11-connector-microsoft/infrastructure-design/cicd-pipeline.md` (pattern).
