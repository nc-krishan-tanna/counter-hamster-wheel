# Security Design — U4 AI gateway

How U4 meets `../nfr-requirements/security-requirements.md` (NFR IDs below). Behaviour is in `../functional-design/functional-spec.md` and `../functional-design/rules.md` (BR IDs); tech choices are in `../nfr-requirements/tech-stack-decisions.md`. Answers are `Q<n>` in `nfr-design-questions.md`.

## Layers a model call passes through

```
caller (U5, U14, U17, settings routes)        worker job (U9, later U7)
        |                                              |
        |                              worker gateway client (35 s wait)
        |                                              |
        |                        POST /internal/ai/complete  (internal address only,
        |                        system credential, X-Organisation-Id; NFR14.3)
        v                                              v
+--------------------------------------------------------------------+
| api/src/ai-gateway (C5 complete)                                    |
|  1. organisation from request context, never an argument (NFR14.1)  |
|  2. load ModelConfig under row-level security; none -> not-configured|
|  3. per-organisation slot (4 per api copy) or rate-limited (NFR5.7)  |
|  4. task -> tier; one 30 s abort signal for the whole call (NFR10.1) |
|  5. open the tier's key for this call only (NFR5.1)                 |
|  6. SDK call, maxRetries 0, through the guarded fetch (NFR5.4)       |
|  7. zod check, 1 MB cap -> ok | invalid-output (NFR5.6)             |
|  8. metadata-only log line and metrics; release slot (NFR6.1)       |
+--------------------------------------------------------------------+
        |
        v
provider (HTTPS) or OpenAI-compatible endpoint
```

<!-- Text fallback: Callers inside api call the gateway module directly. Worker jobs call a small client that posts to an internal-only api route with the worker's system credential and the job's organisation. Inside api the gateway takes the organisation from the request context, loads its settings under row-level security, takes a per-organisation slot, picks the model tier, starts one 30-second deadline, opens the key for this call only, calls the provider through the multi-provider library with retries off and through a guarded fetch, checks the reply against the schema and size cap, logs only metadata, and releases the slot. -->

## Module and boundary (Q2)

- U4 is the module `api/src/ai-gateway/`. Its `index` exports only the C5 interface (`complete`, `testConnection`), the settings service used by the settings routes, and the result types. Other modules import only that `index`; the existing module-boundary lint rule enforces it (C7).
- The settings routes (`GET`, `PUT`, `DELETE /settings/ai-model`, `POST /settings/ai-model/test`) and the internal route (`POST /internal/ai/complete`, route class `internal`, like U2's `/internal/emails/...`) are registered from U4's module.
- The worker gets `worker/src/ai-gateway-client.ts`: it implements the same C5 `complete` signature by calling the internal route, so a job handler cannot tell the difference. It holds no key and opens no provider connection (BR3.8).
- **Output schemas across the internal route.** A zod schema cannot cross HTTP, so the client converts it with zod's own `z.toJSONSchema` and sends that JSON Schema in the request body. `api` hands it to the provider as the structured-output request (through the SDK's JSON Schema form) and applies the 4,000-token and 1 MB caps, but does not judge the shape. The client then checks the returned output against the original zod schema; a failure becomes `invalid-output` with the zod issue paths, exactly as an in-`api` call would return. The JSON Schema body is limited to 64 KB and must be an object schema, else `422 validation-failed`.

## Keys at rest (NFR5.1, NFR5.2; Q1)

| Item | Design |
|---|---|
| Encryption keys | `AI_KEY_ENCRYPTION_KEYS`, a comma-separated list of `<version>:<base64 32 bytes>`. Required at start in every install: `api` refuses to start if it is missing, empty, or any entry is not 32 bytes (Q1). The highest version seals; every listed version can open. `.env.example` names it with a one-line generate command (`openssl rand -base64 32`) and no value |
| Sealing | AES-256-GCM, a fresh 12-byte random nonce per seal, additional data `"<organisationId>:<credentialId>"`. Stored: version, nonce, ciphertext and tag in `ai_provider_credentials` |
| Opening | Only inside `complete` and `testConnection`, for the organisation of the current request, into a local variable that is passed to the provider and dropped when the call ends. Never cached across calls |
| Start-up check | `api` checks the shape of `AI_KEY_ENCRYPTION_KEYS` at start. The `migrate` step, which runs before every start and in the deploy preflight as the owner role that may read across organisations, also checks that every version referenced by a stored credential is listed and opens one credential per referenced version. A missing version or a failed open stops it with a plain message naming the version, so a wrong value is caught before any call, never by marking keys |
| Unreadable key | During a call, a seal whose version this `api` copy does not list returns `unavailable/not-configured` and marks nothing (another copy may be mid-rollout). Only a seal whose version is listed and still fails to open (tampered, or sealed under a different key with the same version number) marks `needs_reentry`, in a statement scoped to that `credential_id`, so a key replaced in the meantime is never marked (BR2.3) |
| Rotation (W6) | Order: add the new version to every `api` copy's environment and restart them all; only then run the reseal. Until every copy lists the new version, no copy seals with it, because new seals use the highest version listed on that copy and the reseal is run last. `db/src/reseal-ai-keys.ts`, run in the `migrate` image as the owner role, re-seals every credential with the highest version, then prints a count of credentials per version. The operator removes an old version once its count is 0 |
| Write-only | Settings reads build `ModelSettingsView` from the credential's `created_at` and `needs_reentry` columns, never from the ciphertext. No route, MCP tool, export or error carries the key. Provider error bodies are discarded; every failure maps to a fixed message of ours. Request-header and SDK debug logging stay off (NFR5.2) |

## Access (NFR5.3, NFR14.1 to NFR14.3)

- Settings routes run the normal hook chain (organisation from address, then principal, then Origin check on cookie writes) and require the Admin role; any other role gets `403`, another organisation's Admin `404`.
- `ai_model_configs` and `ai_provider_credentials` carry `organisation_id`, the `organisation_only` row-level security policy, composite `(organisation_id, id)` foreign keys, and grants to `ce_api` only (the worker role gets none). Both are added to `check:isolation`.
- `POST /internal/ai/complete` is the `internal` route class: answered only on the internal address, `404` elsewhere; it needs the worker's system credential (`401` without it) and takes the organisation from `X-Organisation-Id`, checked active like every internal call. The body is the C5 `complete` input; no field names an organisation. The worker credential may act for any active organisation it names: this is the existing C1 worker-access trust, accepted at Contract Design, and U4 adds nothing to it.

## Outbound connections (NFR5.4, NFR5.5)

- One guarded fetch function is handed to every provider the SDK creates, on both install modes. On the hosted service it: refuses non-`https` and user-info URLs; resolves the host; refuses if any resolved address is in a blocked range (0.0.0.0/8, loopback, RFC 1918, 100.64/10, 192.0.0.0/24, 198.18.0.0/15, 240.0.0.0/4 and broadcast, link-local incl. metadata, fc00::/7, fe80::/10, multicast, unspecified, ::ffff:0:0/96 and ::/96 forms, 64:ff9b::/96 NAT64, 2002::/16 6to4, 2001::/32 Teredo); connects to the first allowed address with TLS server name and certificate check set to the original host; sets `redirect: 'error'`.
- The same address check function (`checkEndpointAddress`) is called by the settings service on save (BR1.4), and by the guarded fetch on every test and call, so save and call can never disagree.
- On a self-hosted install the same function skips the address check and allows `http`; the settings read carries an "unencrypted" notice for `http` endpoints.
- Hosted providers (Anthropic, OpenAI, Google, Mistral) use their fixed `https` base addresses from the SDK; their address check is skipped because the address is not organisation-supplied.

## Untrusted output (NFR5.6)

- Prompts are built by callers with instructions first and source content inside a delimited data section; U4 provides the helper that wraps content, so every caller does it the same way. The helper uses a fresh random boundary for every call (for example `<<DATA 9f3c…>>`) and the instructions name it, so content cannot close the section by guessing the delimiter. This lowers, but cannot remove, the risk of hostile content steering the model, which is why output is only ever data a person reviews (below).
- `maxOutputTokens` is 4,000 unless a caller asks for fewer. The guarded fetch stops reading after 1 MB and the call returns `invalid-output`.
- With an output schema, the zod check runs on the parsed reply; failure returns `invalid-output` with the zod issue paths only. Output is returned as data; U4 never acts on it.

## Limits (NFR5.7, NFR10.1)

- Each `api` copy keeps a map of in-flight calls per organisation. Taking a slot when 4 are taken returns `unavailable/rate-limited` at once; the slot is released in a `finally`, so errors and aborts free it. The worker client passes `rate-limited` back unchanged and the job defers without counting an attempt (C3).
- Connection tests use `rate_limit_counters` with a new rule `ai_model_test`, keyed by organisation, at most 10 in each fixed 60-second window (so up to 20 can fall within any rolling minute across a window edge; accepted, as U2's limits do). Both `POST /settings/ai-model/test` and `PUT /settings/ai-model` count against it, because a save runs the test; past the limit, a test gets `429` with `Retry-After`, and a save is stored but its test is skipped and the status stays `untested`. A test's model requests use this limit only, not the call slots.
- One `AbortSignal.timeout` of the call's limit (at most 30 s) covers resolve, connect and reply. The SDK runs with `maxRetries: 0`. The connection test runs main and light at the same time with 15 s each.

## Logging and metrics (NFR6.1, NFR15.1)

- One log line per call: organisation id, task, tier, provider, model, duration, outcome, reason, token counts. Settings saves and removals log organisation, Admin, action and time (BR1.6). No prompt, reply, key or endpoint credential ever.
- Metrics `ai_call_duration_seconds{task,tier,outcome}` and `ai_calls_total{task,outcome,reason}`, with no organisation label.
- The settings read includes the fixed notice that content is sent to the chosen provider and processed under its terms and regions (NFR15.1).

## Functional Design points settled here

- The internal route's path is `POST /internal/ai/complete` (raised in the Functional Design review).
- `needs_reentry` is set per credential id, outside the save transaction, so it can never mark a key saved after the failing call (raised in the same review).
- BR2.3 is refined here: an unlisted key version during a call marks nothing, and a wrong encryption key is caught at start, not by marking keys.
- BR2.3's start-up rule is now stricter (Q1): `api` needs `AI_KEY_ENCRYPTION_KEYS` at start in every install, not only once keys are stored.

## Sources
- `nfr-design-questions.md` Q1, Q2 and the confirmed summary.
- `../nfr-requirements/security-requirements.md`, `../nfr-requirements/tech-stack-decisions.md`.
- `../functional-design/functional-spec.md`, `../functional-design/rules.md`.
- `inception/contract-design/contract-summary.md` (C1 worker access, C3, C5, C7).
