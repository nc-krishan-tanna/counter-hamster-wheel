# Code Generation Plan — U4 AI gateway

## Summary

- Builds: the AI gateway module in `api` (model settings, encrypted keys, guarded calls to any provider, limits), the worker's gateway client, and the deploy changes for the new encryption key
- Touches: `db/src/migrations/0015_ai_gateway.ts`, `api/src/ai-gateway/`, `worker/src/ai-gateway-client.ts`, `db/src/reseal-ai-keys.ts`, `db/src/migrate.ts`, `api/src/config.ts`, `compose.yaml`, `.env.example`, `deploy/set-env-key.sh`, `.github/workflows/ci.yml` and `deploy.yml`, `openapi`, `scripts/check-isolation.ts`
- Tests: about 75 tests in `*.u4.test.ts` files (unit, integration against real PostgreSQL and a stub provider, isolation), plus one end-to-end check

Story: US6.6 "Choose the AI model" (AC6.6.1 to AC6.6.3), shared with U19, which builds the screen. Design: `../functional-design/`, `../nfr-requirements/`, `../nfr-design/`, `../infrastructure-design/`. Methodology: TDD, per the team's Testing Contract (Red, Green, Refactor for each layer). No frontend layer: U19 owns the settings screen.

## Steps

### Setup

- [x] **Step 1. Structure and dependencies.** Create `api/src/ai-gateway/` with an `index.ts` that will export only the C5 interface, the settings service and the result types (C7). Install in `api`, pinned to exact versions: `ai`, `@ai-sdk/anthropic`, `@ai-sdk/openai`, `@ai-sdk/google`, `@ai-sdk/mistral`, `@ai-sdk/openai-compatible`. Add `zod` (same version as the root) to `worker`. (tech-stack-decisions.md; FD Q8)
- [x] **Step 2. Test runner readiness.** Add `test/stub-model-provider.ts`: an in-process HTTP server speaking the Anthropic Messages and OpenAI-compatible chat formats, with switches for a slow reply, a stalled stream, 429, 500, a redirect, an over-size reply and an invalid-JSON reply. Run `npx vitest run --coverage.enabled=false u4.test` and record that it runs (no U4 tests yet). (unit-test-instructions.md)

### Data model and database behaviour

- [x] **Step 3. Red.** `db/test/ai-gateway-schema.u4.test.ts`: the two tables exist with row-level security; organisation B cannot read or write A's rows as `ce_api`; `ce_worker` has no grant on either; a config cannot reference another organisation's credential (composite foreign key); one config per organisation. Record the failing output.
- [x] **Step 4. Green.** `db/src/migrations/0015_ai_gateway.ts`, named elements:
  - `ai_model_configs`: `id`, `organisation_id` (unique; one per organisation, entities.md ModelConfig), `main_connection`, `main_provider`, `main_endpoint`, `main_model`, `main_credential_id`, the same five `light_*` columns (nullable; FD Q3, BR1.2), `status` (`untested`, `passing`, `failing`), `last_tested_at`, `last_test_result` (JSON of ConnectionTestResult), `updated_by`, `updated_at` (BR1.6), `created_at`.
  - `ai_provider_credentials`: `id`, `organisation_id`, `key_version`, `nonce`, `ciphertext`, `auth_tag` (NFR5.1, AES-256-GCM parts), `needs_reentry` (BR2.3), `created_by`, `created_at` (key status "set, when", R-06).
  - Composite `(organisation_id, id)` keys and foreign keys, `organisation_only` row-level security policy, grants to `ce_api` only (NFR14.2), following `0013_u3_policies_grants.ts`.
- [x] **Step 5. Refactor** with the tests green.

### Repository

- [x] **Step 6. Red.** `api/src/ai-gateway/repo.u4.test.ts`: read a config with its credentials' status inside `withOrganisation`; save replaces a key and deletes the old credential in one transaction (BR2.4); remove deletes config and credentials; `markNeedsReentry(credentialId)` touches only that credential (R-02 of the Functional Design review).
- [x] **Step 7. Green.** `api/src/ai-gateway/repo.ts` (Kysely, parameters only).
- [x] **Step 8. Refactor.**

### Business logic

- [x] **Step 9. Red: key sealing.** `seal.u4.test.ts`: round trip; a ciphertext moved to another organisation or credential id fails to open; highest listed version seals; an unlisted version is reported as "unlisted", a listed version that fails as "failed" (security-design.md, R-02); malformed `AI_KEY_ENCRYPTION_KEYS` values are refused.
- [x] **Step 10. Green.** `api/src/ai-gateway/seal.ts` (Node `crypto`, AES-256-GCM, 12-byte random nonce, additional data `organisationId:credentialId`).
- [x] **Step 11. Red: address guard.** `address-guard.u4.test.ts` with a stubbed resolver: every blocked range in security-design.md (IPv4, IPv6, mapped, NAT64, 6to4, Teredo) is refused on the hosted service and accepted when self-hosted; `http` and user-info refused on hosted; a name that resolves inward later is refused; the connection is made to the checked address with TLS checked against the original name; redirects are refused; reading stops past 1 MB; the abort signal cuts off a stalled reply (NFR5.4, NFR5.6, NFR10.1).
- [x] **Step 12. Green.** `api/src/ai-gateway/address-guard.ts` (`checkEndpointAddress`) and `guarded-fetch.ts`.
- [x] **Step 13. Red: calls.** `complete.u4.test.ts` against the stub provider: no settings gives `unavailable/not-configured` without a request (BR3.3); summarise and draft use the light model when set, the rest the main model (BR3.2); timeout, connection, 429 and 500 map to their reasons with exactly one request sent (`maxRetries: 0`, NFR10.1); schema mismatch and over-size give `invalid-output` with no reply text (BR3.5); a caller timeout above 30 s is cut to 30 s (BR3.6); an unlisted key version gives `not-configured` and marks nothing, a failed open marks only that credential (BR2.3); the fifth concurrent call for one organisation gets `rate-limited`, a thrown or aborted call frees its slot, another organisation is unaffected (NFR5.7); the log line and metrics carry no prompt, reply or key (NFR5.2, NFR6.1); the data-section helper uses a fresh boundary each call (NFR5.6).
- [x] **Step 14. Green.** `api/src/ai-gateway/complete.ts`, `limits.ts`, `prompt.ts` (data-section helper), `metrics.ts` (`ai_call_duration_seconds`, `ai_calls_total`) using the SDK providers through the guarded fetch.
- [x] **Step 15. Red: settings and connection test.** `settings.u4.test.ts`: save validates fields and the provider list (anthropic, openai, google, mistral) and refuses a malformed address (`invalid-endpoint`) or, on hosted, a non-public one (`address-not-allowed`) (BR1.2 to BR1.4); a valid but wrong endpoint saves and the test fails with its reason (BR1.5, AC6.6.2); main and light are tested at the same time, 15 s each, so a save with two stalled models answers within 20 s; the eleventh test or save in a window skips or refuses the test (`ai_model_test` rule, R-03); the settings view never contains the key and shows key status, the provider notice and, for `http` endpoints self-hosted, the unencrypted notice (NFR5.2, NFR5.5, NFR15.1); provider error text never reaches the result.
- [x] **Step 16. Green.** `api/src/ai-gateway/settings.ts`, `connection-test.ts`; add `ai_model_test` (60 s, max 10) to `LIMITS` in `api/src/access/rate-limits.ts`.
- [x] **Step 17. Refactor** the business logic with all tests green.

### API / endpoint

- [x] **Step 18. Red.** `api/src/ai-gateway/routes.u4.test.ts`: `GET`, `PUT`, `DELETE /settings/ai-model` and `POST /settings/ai-model/test` need Admin (`403` for other roles), `404` for another organisation's Admin, `422` on invalid input, and never return a key (NFR5.3, AC6.6.3); `POST /internal/ai/complete` answers `404` on public addresses, `401` without the worker credential, runs for `X-Organisation-Id` only, refuses a JSON Schema over 64 KB or not an object schema with `422`, and returns the C5 result (NFR14.3). Isolation tests for all five routes. `api` refuses to start without a valid `AI_KEY_ENCRYPTION_KEYS` (FD Q1 of NFR Design).
- [x] **Step 19. Green.** `api/src/ai-gateway/routes.ts`, registered from `app.ts`; `AI_KEY_ENCRYPTION_KEYS` added to the always-required names in `api/src/config.ts`; the OpenAPI spec gains the settings routes and their schemas (C1, spec first).
- [x] **Step 20. Red: worker client.** `worker/src/ai-gateway-client.u4.test.ts`: same `complete` signature; converts the zod schema with `z.toJSONSchema` and checks the reply against the original zod schema (`invalid-output` on mismatch); 35 s wait then `unavailable/connection`; `api` down gives `unavailable/connection`; `rate-limited` passes through unchanged so a job defers (C3).
- [x] **Step 21. Green.** `worker/src/ai-gateway-client.ts`.
- [x] **Step 22. Refactor** the API and client with all tests green.

### Environment, build and deploy

- [x] **Step 23. Red then Green: migrate checks and reseal.** `db/test/ai-keys.u4.test.ts`: `migrate --check` fails when `AI_KEY_ENCRYPTION_KEYS` is missing, malformed, missing a version a stored credential uses, or cannot open a credential; `db/src/reseal-ai-keys.ts` re-seals every credential with the highest version and prints counts per version. Then implement both in `db/src/migrate.ts` and `db/src/reseal-ai-keys.ts`.
- [x] **Step 24. Red then Green: `deploy/set-env-key.sh`.** `scripts/set-env-key.u4.test.ts` runs the script on a temporary file: adds a missing name, replaces an existing one, keeps every other line and mode `600`, refuses empty and multi-line values. Then write the POSIX script.
- [x] **Step 25. Configuration.** `compose.yaml`: `AI_KEY_ENCRYPTION_KEYS: ${AI_KEY_ENCRYPTION_KEYS:?}` on `api` and `migrate`; `compose.hosted.yaml` unchanged (it overrides only `web`'s environment); `.env.example` gets the name and the generate comment; `deploy/README.md` gets the setup and rotation steps (with `--env-file release.env` in the reseal command); `ci.yml` writes a random value into the CI `.env`; `deploy.yml` adds "Write the AI encryption key" (secret in the `live` environment, stdin over SSH) before "Preflight" (cicd-pipeline.md).
- [x] **Step 26. Isolation check and end-to-end.** Add the two tables and five routes to `scripts/check-isolation.ts`; add `e2e/w-ai-settings.u4.test.ts`: an Admin of organisation A reads "not configured" with no key fields; B's Admin gets `404` on A's address.

### Documentation and traceability

- [x] **Step 27.** Write `code-summary.md`, `traceability.json` and the source manifest; update contract C5 in `inception/contract-design/contract-summary.md` with the changes listed in `functional-spec.md` (key storage, worker path, `not-configured`, `usage`, the internal route).

## Story to step traceability

| Acceptance criterion | Steps |
|---|---|
| AC6.6.1 Self-run endpoint used by extraction, assessment and summaries | 13, 14, 20, 21 |
| AC6.6.2 Invalid endpoint fails the connection test with the reason | 15, 16, 18, 19 |
| AC6.6.3 Provider key stored as a secret, not shown again | 3, 4, 9, 10, 15, 18, 19 |

## Sources
- `../functional-design/` (entities, rules, functional spec), `../nfr-requirements/`, `../nfr-design/security-design.md`, `../infrastructure-design/cicd-pipeline.md`.
- `inception/contract-design/contract-summary.md` (C1, C3, C5, C7), `inception/units-generation/unit-of-work.md` (U4).
- The team's Testing Contract (TDD, 80% line coverage, CI).

## Testing Contract

```json
{
  "version": 1,
  "methodology": "tdd",
  "source": "team",
  "ordering": "For each testable layer, write a failing test first, then write the smallest code that makes it pass, then refactor with the tests green before moving on.",
  "scope": "mvp",
  "test_strategy": "standard",
  "project_type": "greenfield",
  "applicable_notes": [
    {
      "layer": "org",
      "text": "We treat tests as a first-class deliverable in every Bolt. The specific\nmethodology (TDD, BDD, ATDD, or classic test-after) is affirmed at\npractices-discovery and recorded in `team.md` under this heading with explicit\n`Methodology` and `Ordering` fields; Code Generation resolves those fields\nindependently from coverage, tooling, and scope notes.\n\nWhen no posture has been affirmed, our default per scope is:\n- **Methodology**: test-after\n- **Ordering**: implement each applicable testable layer, then write and run\n  that layer's tests.\n- `mvp`, `enterprise`, `feature`, `infra` add an 80% line-coverage\n  floor and CI execution before merge.\n- `bugfix`, `security-patch` add a targeted regression for the specific\n  bug/vulnerability and require the existing suite to remain green.\n- `express` uses the Minimal strategy: requirement-driven unit tests (one per\n  requirement, with a happy-path floor per component); existing tests remain\n  green.\n- `poc`, `refactor`, `workshop`, `classic` add no extra new-test floor and require the\n  existing suite to remain green.\n\nThe active `Test Strategy` still applies in every scope and determines test\nvolume/types. Scope floors are additive; they never reduce or replace the\nselected strategy.\n\nBuild and Test verifies defined coverage floors and affirmed quality targets;\nthey may not be weakened to make a step pass.\n\nAffirm a stricter posture in `team.md` if the team commits to one."
    },
    {
      "layer": "team",
      "text": "We write tests first. For every piece of work, the failing test comes before\nthe code that makes it pass.\n\n- **Methodology**: tdd\n- **Methodology evidence**: The team chose \"tests first (TDD): write the test,\n  then the code that passes it\" in the practices interview (Q3) and confirmed\n  it in the summary.\n- **Ordering**: For each testable layer, write a failing test first, then write\n  the smallest code that makes it pass, then refactor with the tests green\n  before moving on.\n- **Coverage floor**: at least 80% line coverage.\n- **CI**: the tests run in CI on every change; a failing test blocks the merge.\n- **Languages**: the rules apply equally to TypeScript and Rust code.\n- **Not allowed**: tests that pass whatever the code does.\n- **Tooling (suggestion only, not yet chosen)**: Vitest for TypeScript and\n  `cargo test` for Rust; the final choice is made with the tech stack."
    }
  ],
  "obligations": {
    "strategy": "standard",
    "strategy_volume": [
      "Five to eight tests per component.",
      "Unit tests plus integration tests for key boundaries.",
      "Add E2E, performance, or security tests when requirements demand them."
    ],
    "scope_floor": [
      "Meet an 80% line-coverage floor.",
      "Run the selected tests in CI before merge."
    ],
    "combination_rule": "Apply every selected-strategy obligation and every scope-floor obligation; neither replaces the other, and a targeted scope regression may add the narrowest necessary test type beyond the strategy default."
  },
  "plan_profile": {
    "methodology": "tdd",
    "runner_step": "Bootstrap the minimal test runner/configuration and record the exact unit-scoped command.",
    "runner_ready_before_first_test": true,
    "testable_layers": [
      "Data model / database behavior",
      "Repository / data access",
      "Business logic",
      "API / endpoint",
      "Frontend behavior"
    ],
    "steps": [
      "Project structure and production configuration skeleton.",
      "Bootstrap the minimal test runner/configuration and record the exact unit-scoped command.",
      "Data model / database behavior - Red: write the failing tests and record the failing command output.",
      "Data model / database behavior - Green: implement only enough behavior to pass.",
      "Data model / database behavior - Refactor: improve the implementation while tests stay green.",
      "Repository / data access - Red: write the failing tests and record the failing command output.",
      "Repository / data access - Green: implement only enough behavior to pass.",
      "Repository / data access - Refactor: improve the implementation while tests stay green.",
      "Business logic - Red: write the failing tests and record the failing command output.",
      "Business logic - Green: implement only enough behavior to pass.",
      "Business logic - Refactor: improve the implementation while tests stay green.",
      "API / endpoint - Red: write the failing tests and record the failing command output.",
      "API / endpoint - Green: implement only enough behavior to pass.",
      "API / endpoint - Refactor: improve the implementation while tests stay green.",
      "Frontend behavior - Red: write the failing tests and record the failing command output.",
      "Frontend behavior - Green: implement only enough behavior to pass.",
      "Frontend behavior - Refactor: improve the implementation while tests stay green.",
      "Environment/build configuration.",
      "Documentation and traceability."
    ]
  },
  "input_sha256": "sha256:820b96624d81e21a900353f3bb9f15e6c2c73ba640d8a719f6f2477935024770",
  "contract_sha256": "sha256:a78c365615ef2e8e756bc013980845ff0bf844f1cc63455677df97adab0de188"
}
```
