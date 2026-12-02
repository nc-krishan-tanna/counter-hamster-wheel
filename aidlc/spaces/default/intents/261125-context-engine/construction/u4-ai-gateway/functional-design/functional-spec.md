# Functional Specification — U4 AI gateway

U4 is the one way the engine reaches an AI model (component `AIGateway`, contract C5). It implements US6.6 "Choose the AI model" from `inception/user-stories/stories.md`, together with U19, which builds the settings screen. This file is the source of truth for U4's workflows and state transitions. The data shapes are in `entities.md` and the decision logic in `rules.md`; the diagram and rules table below are derived views. Answers are `Q<n>` in `functional-design-questions.md`.

## Decisions taken in this stage

| Decision | Answer | Effect |
|---|---|---|
| Model on the hosted service | Each organisation brings its own (Q1) | No default model; a new organisation is not configured (BR5.1) |
| Providers | Every major hosted provider plus open-source models (Q2), through a multi-provider library inside U4, chosen as the Vercel AI SDK (Apache 2.0) (Q8) | No per-provider adapters of our own; open-source runtimes such as Ollama or vLLM through an OpenAI-compatible endpoint |
| Models per task | One main model plus an optional cheaper light model (Q3) | Summaries and drafting use the light model when set (BR3.2) |
| No model set up | "unavailable" with reason `not-configured` (Q4) | Callers degrade as for any other unavailable reason (BR3.3) |
| Where keys live | Encrypted in the database with a key from the environment (Q5) | One new environment variable, also needed by self-hosters (BR2.2, BR2.3) |
| Self-run addresses | Public HTTPS only on the hosted service; any address when self-hosted (Q6) | Checked on save and on every call (BR1.4) |
| Worker access | The worker's calls run in `api` through an internal route (Q7) | Keys never leave `api` (BR3.8) |

## Additive changes to contract C5

The first two change what C5 says about how U4 works inside, not what any caller sends or receives; U4 owns C5, so it records them here and the contract text is updated with the code (spec first, contract-summary rule). The rest are additive and change nothing for existing callers.

- **Supersedes C5 "provider keys come from the secret store"**: an organisation's provider keys are typed in by its Admin and stored encrypted in the database; only the encryption key comes from the server's environment (Q5, BR2.2). The C5 rule that keys are never returned or logged is unchanged.
- **Supersedes the C5 and system-diagram path "worker reaches the model through the AI adapter"**: the worker's model calls run in `api` through the internal route below; the worker holds no keys and makes no provider connection (Q7, BR3.8). Callers in the worker keep the same C5 interface.
- `unavailable.reason` gains `not-configured` (Q4).
- `ok` results may carry `usage` (input and output token counts) when the provider reports them.
- `complete` chooses the model tier from `task` (BR3.2); callers do not name a model.
- `testConnection` error codes are listed in `entities.md` (`ConnectionTestResult`).
- C1 gains an internal-address-only route, owned by U4, through which the worker's gateway client runs `complete`. It has the same input and result as C5 and the same isolation test as every other route (NFR14).
- C1 `/settings/ai-model`: `GET` returns `ModelSettingsView` (`entities.md`): the choices and, per tier, whether a key is set, when, and whether it needs to be entered again - never the key; `PUT` saves and runs the test (BR1.5); `DELETE` removes the settings and their keys.

## Workflows

### W1 Admin saves the model settings (US6.6)

1. An Admin sends the main model, the optional light model and any keys (BR1.1).
2. U4 checks the fields (BR1.2, BR1.3) and, on the hosted service, the endpoint address (BR1.4). A missing field, an unsupported provider, a malformed address (`invalid-endpoint`) or, on the hosted service, a non-public address (`address-not-allowed`) refuses the whole save with `validation-failed` naming the field and the reason.
3. In one transaction for the organisation: each new key is sealed and stored and the key it replaces is deleted (BR2.2, BR2.4); the settings are written with status `untested`, the Admin and the time, and one log line records the save (BR1.6).
4. U4 runs the connection test (W2) and records the result (BR1.5).
5. The reply is the `ModelSettingsView` with the test result (never the key, BR2.1). AC6.6.2 is met two ways: a malformed or not-allowed endpoint is refused at step 2 with its reason; a well-formed endpoint that is wrong (unreachable, wrong path, not OpenAI-compatible, wrong key) saves and comes back failing with its reason.

### W2 Connection test

1. Triggered by a save (W1) or by an Admin (`/settings/ai-model/test`).
2. For the main model, then the light model if set: send the fixed test request with a 15-second limit and check the structured reply (BR4.1, BR3.5).
3. Map each outcome to `ok` or an error code with a plain message, stopping at the first error.
4. Store `lastTestedAt`, the result and the status (`passing` or `failing`); return the result.

### W3 A Unit inside `api` calls the model

1. A caller (U5, U14, U17, or U19 through the settings routes) calls `complete` with a task, prompt, optional output schema and optional timeout.
2. U4 takes the organisation from the current request context (BR3.1). No settings: return `unavailable/not-configured` at once (BR3.3).
3. Pick the tier from the task (BR3.2) and limit the timeout to 30 seconds (BR3.6).
4. Open the tier's key for this call only (BR2.2). A key that cannot be opened: `unavailable/not-configured` (BR2.3).
5. On the hosted service with an OpenAI-compatible endpoint, check the address actually connected to (BR1.4).
6. Send the request through the multi-provider library. Map the outcome to `ok`, `invalid-output` or `unavailable` with its reason (BR3.4, BR3.5).
7. Record the call's metadata, never its content (BR3.7), and return the result.

### W4 A worker job calls the model

1. A job handler (U9 extraction, later U7) calls the worker's gateway client with the same input as W3.
2. The client sends it to `api`'s internal route with the worker's system credential and the job's organisation, waiting up to 35 seconds (BR3.8, C1 worker access).
3. `api` resolves the organisation as for any internal call and runs W3 from step 2.
4. The client returns the result unchanged. `unavailable` means the job defers without counting an attempt (C3 `ai_unavailable`). If `api` cannot be reached, or does not answer within 35 seconds, the client returns `unavailable/connection`.

### W5 Admin removes the model settings

1. An Admin deletes the settings (BR1.1).
2. In one transaction the settings and their keys are deleted; one log line records the removal (BR2.4, BR1.6).
3. From then on every call returns `unavailable/not-configured`.

### W6 Operator rotates the encryption key

1. The environment holds the encryption keys as a numbered list (for example `AI_KEY_ENCRYPTION_KEYS` = `2:<key>,1:<key>`); the highest number seals new keys and every listed version can open. The operator adds a new version, keeping the old one, and restarts `api`.
2. A maintenance command re-seals every stored key with the newest version, organisation by organisation (BR2.2), and reports how many keys each version still seals.
3. When the report shows no key on the old version, the operator removes it from the environment.
4. If the old version is removed too early, the affected keys read as missing and their Admins are asked to enter them again (BR2.3).

## Errors and edge cases

| Situation | Result |
|---|---|
| Non-Admin opens or changes the settings | `forbidden` (BR1.1) |
| Provider chosen without a key | `validation-failed` naming the key (BR1.3) |
| Hosted service, endpoint `http://10.0.0.5` or a name resolving to a private address | `validation-failed`, `address-not-allowed` (BR1.4) |
| Name that resolved publicly at save time and privately later | That call returns `unavailable/connection` (BR1.4) |
| Wrong key | Saved; test: `authentication-failed`. Calls: `unavailable/provider-error` (BR3.4) |
| Endpoint well formed but not OpenAI-compatible, or wrong path | Saved; test: `provider-error` or `model-not-found` with its reason (BR1.5, BR4.1) |
| Endpoint redirects | Not followed; the call or test fails as `unreachable` / `unavailable/connection` (BR1.4) |
| Stored key cannot be decrypted | Calls: `unavailable/not-configured`; settings show that tier's key as needing re-entry (BR2.3) |
| Provider rate limit | `unavailable/rate-limited`; callers degrade, worker jobs defer |
| Reply does not match the schema | `invalid-output` with the errors, no automatic retry (BR3.5) |
| Caller asks for a 60-second timeout | Reduced to 30 seconds (BR3.6) |
| Encryption key missing at start while keys are stored | `api` refuses to start with a plain message (BR2.3) |
| Organisation suspended | Its requests and jobs are refused before they reach U4 (U2, U9) |
| Two Admins save at once | The later save wins; both are recorded (BR1.6) |

## State machine: ModelConfig

```mermaid
stateDiagram-v2
    [*] --> NotConfigured
    NotConfigured --> Untested: Admin saves settings
    Untested --> Passing: test ok
    Untested --> Failing: test error
    Passing --> Untested: Admin saves new settings
    Failing --> Untested: Admin saves new settings
    Passing --> Failing: Admin reruns test, error
    Failing --> Passing: Admin reruns test, ok
    Passing --> NotConfigured: Admin removes settings
    Failing --> NotConfigured: Admin removes settings
    Untested --> NotConfigured: Admin removes settings
```

<!-- Text fallback: An organisation starts with no model settings. Saving settings makes them untested; the connection test that follows makes them passing or failing. Saving again makes them untested again. Rerunning the test moves between passing and failing. Removing the settings from any state returns to not configured. "Not configured" means no ModelConfig exists. -->

Calls run in every state except NotConfigured. The status reflects the last test only; a failing status does not block calls, which report their own result.

## Entity relationships (derived from `entities.md`)

```mermaid
erDiagram
    ORGANISATION ||--o| MODEL_CONFIG : "has at most one"
    MODEL_CONFIG ||--|{ MODEL_CHOICE : "main and optional light"
    MODEL_CHOICE }o--o| PROVIDER_CREDENTIAL : "uses key"
    ORGANISATION ||--o{ PROVIDER_CREDENTIAL : "owns"
```

<!-- Text fallback: An organisation has at most one model config. A model config has a main model choice and an optional light one. Each choice may use one stored provider credential. Every credential belongs to one organisation. -->

## Rules summary (derived from `rules.md`)

| Group | Rules | Summary |
|---|---|---|
| Model settings | BR1.1 to BR1.6 | Admins only; main plus optional light; key or address required; public HTTPS on the hosted service; save then test; changes recorded |
| Keys | BR2.1 to BR2.4 | Write-only; encrypted with an environment key; no start without it; replace and remove |
| Calls | BR3.1 to BR3.8 | Current organisation only; task to tier; not configured; three results; schema check; 30 seconds; no content logged; worker calls through api |
| Connection test | BR4.1 | Fixed small request, plain codes |
| Hosted service | BR5.1 | No default model |

## Acceptance criteria covered

- **AC6.6.1** (self-run endpoint used by extraction, assessment and summaries): W3, W4, BR3.1, BR3.2.
- **AC6.6.2** (invalid endpoint fails the connection test with its reason): W1, W2, BR1.3, BR1.5, BR4.1.
- **AC6.6.3** (provider key stored as a secret, not shown again): W1, BR2.1, BR2.2.

U19 builds the settings screen and its first-run step on top of these routes.

## Not in U4

- The settings screen and first-run step (U19).
- How each caller degrades on `unavailable` (U5, U9, U14, U17).
- Usage limits or billing for AI use; with Q1 each organisation pays its own provider.

## Sources
- `functional-design-questions.md` Q1 to Q8 and the confirmed summary.
- `inception/units-generation/unit-of-work.md` (U4), `inception/units-generation/unit-of-work-story-map.md` (US6.6).
- `inception/user-stories/stories.md` (US6.6).
- `inception/requirements-analysis/requirements.md` (FR6.4, FR12.3, FR13.2, FR14, NFR6, NFR10, NFR14).
- `inception/domain-design/components.md` (AIGateway).
- `inception/contract-design/contract-summary.md` (C1, C3, C5).
