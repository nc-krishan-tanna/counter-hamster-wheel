# Code Summary — U4 AI gateway

U4 is built as planned in `code-generation-plan.md` (Steps 1 to 27, all ticked), tests first (Red, Green, Refactor) per the team's Testing Contract. It gives the engine one way to reach an AI model: Admins choose a main model and an optional light model, keys are stored encrypted, every call goes through a guarded connection, and the worker reaches the model through `api`.

## Files

### Created

| File | What it is |
|---|---|
| `db/src/migrations/0015_ai_gateway.ts` | `ai_provider_credentials` and `ai_model_configs`, composite `(organisation_id, id)` keys, checks, `organisation_only` row-level security, grants to `ce_api` only |
| `db/src/ai-key-seal.ts` | AES-256-GCM sealing: `parseKeyring`, `sealKey`, `openKey` (`unlisted` or `failed`) |
| `db/src/reseal-ai-keys.ts` | Rotation command: re-seals with the highest version, prints keys per version |
| `api/src/ai-gateway/index.ts` | The module's only entry point (C5 interface, settings service, result types) |
| `api/src/ai-gateway/types.ts` | C5 shapes: tasks, `ModelResult`, `ConnectionTestResult` |
| `api/src/ai-gateway/repo.ts` | Settings and sealed keys inside `withOrganisation`; save deletes replaced keys; `markNeedsReentry(credentialId)` |
| `api/src/ai-gateway/seal.ts` | Re-exports the sealing code from `@ce/db` |
| `api/src/ai-gateway/address-guard.ts` | `checkEndpointAddress`: every blocked range, https and no user-info on the hosted service |
| `api/src/ai-gateway/guarded-fetch.ts` | The SDK's fetch: connects to the checked address, TLS checked against the original name, no redirects, 1 MB cap, abort signal |
| `api/src/ai-gateway/complete.ts` | C5 `complete`: tier from the task, 30-second limit, key opened per call, `maxRetries: 0`, result mapping, log line and metrics |
| `api/src/ai-gateway/limits.ts` | 4 calls in flight per organisation per `api` copy (slot freed in `finally`) |
| `api/src/ai-gateway/prompt.ts` | `promptWithData`: data section with a fresh random boundary |
| `api/src/ai-gateway/metrics.ts` | `ai_call_duration_seconds`, `ai_calls_total` |
| `api/src/ai-gateway/connection-test.ts` | Main and light tested at the same time, 15 seconds each, fixed messages |
| `api/src/ai-gateway/settings.ts` | Read, save (validate, seal, save, test), test, remove; the settings view |
| `api/src/ai-gateway/routes.ts` | `GET`, `PUT`, `DELETE /v1/settings/ai-model`, `POST /v1/settings/ai-model/test`, `POST /internal/ai/complete` |
| `worker/src/ai-gateway-client.ts` | The worker's C5 client: zod schema sent as JSON Schema, reply checked against the zod schema, 35-second wait |
| `deploy/set-env-key.sh` | POSIX script: sets one `NAME=value` in `.env` from standard input, file replaced whole, mode 600 |
| `test/stub-model-provider.ts` | In-process stub speaking the Anthropic and OpenAI-compatible formats, with fault switches and optional TLS |
| Tests | `db/test/ai-gateway-schema.u4.test.ts`, `db/test/ai-keys.u4.test.ts`, `api/test/ai-gateway/{repo,seal,address-guard,complete,settings,routes}.u4.test.ts`, `api/test/isolation/isolation.u4.test.ts`, `api/test/lint/ai-gateway-boundary.u4.test.ts`, `worker/test/ai-gateway-client.u4.test.ts`, `scripts/test/set-env-key.u4.test.ts`, `scripts/test/check-isolation.u4.test.ts`, `e2e/w-ai-settings.u4.test.ts` |

### Changed

| File | Change |
|---|---|
| `db/src/migrate.ts` | Registers 0015; `checkAiKeys`: `migrate` and `migrate --check` stop when a stored key's version is not listed or does not open (names the version only) |
| `db/src/config.ts` | `AI_KEY_ENCRYPTION_KEYS` in the deploy's required names |
| `db/src/schema.ts` | Types for the two tables |
| `api/src/config.ts` | `AI_KEY_ENCRYPTION_KEYS` required in every install mode; a malformed value is refused by name |
| `api/src/app.ts`, `api/src/main.ts` | Gateway and routes registered; the keys passed in from the install config |
| `api/src/access/rate-limits.ts` | `ai_model_test` (60 seconds, at most 10) |
| `api/src/domain/errors.ts` | Optional `code` on a field error (`invalid-endpoint`, `address-not-allowed`) |
| `api/openapi/v1.yaml` | The settings routes, `AiModelChoice`, `code` on problem field errors (all additive) |
| `api/package.json`, `worker/package.json`, `package-lock.json` | Exact pins: `ai` 7.0.186, `@ai-sdk/anthropic` 4.0.112, `@ai-sdk/openai` 4.0.126, `@ai-sdk/google` 4.0.129, `@ai-sdk/mistral` 4.0.92, `@ai-sdk/openai-compatible` 3.0.97 (newest stable from `npm view`); `zod` 4.6.7 in `worker` (the root's version) |
| `eslint.config.js` | `ai-gateway` joins the C7 index-only rule |
| `scripts/check-isolation.ts` | The internal route and the two tables need isolation tests |
| `compose.yaml`, `.env.example`, `deploy/README.md`, `.github/workflows/ci.yml`, `.github/workflows/deploy.yml` | The new secret, its generate comment, setup and rotation steps, a random value in CI, "Write the AI encryption key" before "Preflight"; CI runs the U4 end-to-end check in both shapes |
| `api/test/http/u2-harness.ts`, `api/test/http/main.u1.test.ts`, `db/test/upgrade.u2.test.ts` | Fixtures given the new required variable (random per run) |
| `inception/contract-design/contract-summary.md` | C5 and C1 updated as listed in `functional-spec.md` |

## Decisions taken while building

- **Test file locations.** The plan names `api/src/ai-gateway/*.u4.test.ts` and `worker/src/...`; the root Vitest configuration (which U4 does not change) only collects `api/test`, `worker/test`, `db/test` and `scripts/test`, so the tests live there with the plan's names.
- **Sealing lives in `db`.** The `migrate` image ships only `db/src`, and both the key check and the reseal must open keys there; `api/src/ai-gateway/seal.ts` re-exports the same code.
- **The C5 interface is bound to an organisation.** `gateway.forOrganisation(id).complete(input)`: the request or job layer binds the organisation; no field of the input names one (BR3.1).
- **A tier keeps its stored key only while its provider or endpoint stays the same**, so re-pointing a tier never sends an old key somewhere new.
- **Test seams.** `providerBaseURL` (hosted providers to the stub), `resolve` (stub resolver) and `ca` (test-only trust root) are optional gateway settings that only tests set.
- **`compose.hosted.yaml` is unchanged**, as the plan says: it overrides only `web`'s environment, so `api` and `migrate` get the variable from `compose.yaml`.
- **The worker client is not yet wired into a job handler**: U9 is the first caller.

## Red runs (failing tests first)

| Step | Command | Failing output |
|---|---|---|
| 2 | `npx vitest run --coverage.enabled=false u4.test` | Runner starts; no U4 test files yet |
| 3 | same | `db/test/ai-gateway-schema.u4.test.ts` failed: `relation "ai_provider_credentials" does not exist` (11 skipped) |
| 6 | `... repo.u4.test` | `Cannot find module '../../src/ai-gateway/repo.ts'` |
| 9 | `... seal.u4.test` | `Cannot find module '../../src/ai-gateway/seal.ts'` |
| 11 | `... address-guard.u4.test` | `Cannot find module '../../src/ai-gateway/address-guard.ts'`; after the first Green, one more Red: public IPv4 refused (a `BlockList` matches IPv4 against its IPv6 rules), fixed with separate lists |
| 13 | `... complete.u4.test` | `Cannot find module '../../src/ai-gateway/complete.ts'`; then one Red: metrics registered twice on one registry, fixed by reusing them |
| 15 | `... settings.u4.test` | `Cannot find module '../../src/ai-gateway/connection-test.ts'` |
| 18 | `... routes.u4.test isolation.u4.test` | 13 failed: `expected 404 to be 200` (routes not registered) |
| 20 | `... ai-gateway-client.u4.test` | `Cannot find module '../src/ai-gateway-client.ts'` |
| 23 | `... ai-keys.u4.test` | `Cannot find module '../src/reseal-ai-keys.ts'` |
| 24 | `... set-env-key.u4.test` | 3 failed, 4 passed: the refusal cases passed only because the script did not exist yet; the add, replace and create cases failed |

## Results

| Check | Result |
|---|---|
| `npx vitest run --coverage.enabled=false u4.test` | 13 files, **158 tests passed**, 0 failed |
| Full suite `npx vitest run` (with coverage) | 114 files, **831 tests passed**; coverage thresholds met (all files 91.93% lines; `api/src/ai-gateway` 96.93% lines) |
| `npm run typecheck` | Passed (root, api, worker, web, e2e) |
| `npm run lint` | Passed, no findings |
| `npx prettier --check .` | Passed |
| `node scripts/check-isolation.ts` | Every route, tool, job type and listed table has an isolation test |

Docker was available on this machine, so every testcontainers-based test ran against PostgreSQL 16.

**Not run:** `e2e/w-ai-settings.u4.test.ts`. It needs the full stack built and running from the containers (the recorded Construction Verification Command, and CI's two Compose shapes); the images were not built here. The deploy workflow change and `deploy/README.md` steps are untested until the next deploy. `db/src/reseal-ai-keys.ts`'s command-line entry (the `import.meta.main` block) is not covered by a test; its function is.

## Sources
- `code-generation-plan.md`, `unit-test-instructions.md`.
- `../functional-design/`, `../nfr-requirements/`, `../nfr-design/`, `../infrastructure-design/cicd-pipeline.md`.
- `inception/contract-design/contract-summary.md` (C1, C3, C5, C7).
