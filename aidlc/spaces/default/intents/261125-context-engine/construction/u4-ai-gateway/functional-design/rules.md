# Business Rules — U4 AI gateway

The decision logic of the AI gateway: who sets up the model, how keys are kept, which addresses are allowed, which model each task uses, what every call returns, and how the connection test works. Rule IDs are local to this Unit. Answers are `Q<n>` in `functional-design-questions.md`; `summary` is its confirmed summary. Contract C5 is in `inception/contract-design/contract-summary.md`.

```yaml
rules:
  # BR1 Model settings
  - id: BR1.1
    statement: Only an Admin of the organisation can view, save or remove its model settings and run the connection test.
    category: authorization
    applies_to: [ModelConfig]
    trigger: any read or change of model settings, or a connection test
    logic: IF the caller is not an Admin of the organisation the request is for THEN refuse.
    violation: "forbidden"
    source: [FR12.3]
  - id: BR1.2
    statement: An organisation has a main model and may add a cheaper light model.
    category: constraint
    applies_to: [ModelConfig, ModelChoice]
    trigger: model settings are saved
    logic: IF the main model is missing THEN refuse. The light model is optional; removing it makes light tasks use the main model.
    violation: '"validation-failed" naming the field'
    source: [FR12.3, Q3]
  - id: BR1.3
    statement: A hosted provider needs a key; an OpenAI-compatible endpoint needs an address and may have a key.
    category: validation
    applies_to: [ModelChoice]
    trigger: model settings are saved
    logic: IF connection is provider AND the provider is not one of anthropic, openai, google or mistral THEN refuse. IF connection is provider AND no key is given or already stored THEN refuse. IF connection is openai-compatible AND the endpoint is not a well-formed http or https address THEN refuse. These are the only endpoint faults refused at save; an endpoint that is well formed and allowed (BR1.4) but wrong - unreachable, wrong path, not OpenAI-compatible, wrong key - is saved and fails the connection test with its reason (BR1.5, BR4.1, AC6.6.2).
    violation: '"validation-failed" naming the field, with code invalid-endpoint for a malformed address'
    source: [FR6.4, FR12.3, Q2, Q8]
  - id: BR1.4
    statement: On the hosted service a self-run endpoint must be a public HTTPS address; a self-hosted install accepts any address.
    category: policy
    applies_to: [ModelChoice]
    trigger: model settings are saved, and every call to that endpoint
    logic: The install mode is the deployment setting INSTALL_MODE (hosted or self-hosted), the same one that switches sign-up and the operator console (FR14.6). IF the install is the hosted service AND (the endpoint is not https OR any address its name resolves to is private, loopback, link-local, unique-local, a cloud metadata address, an IPv4-mapped or IPv4-compatible IPv6 form of any of these, or otherwise not public) THEN refuse. On every call and test the name is resolved again, the resolved address is checked, and the connection is made to that checked address (not resolved a second time), so a name that later resolves inward is caught. Redirects are never followed. If the multi-provider library cannot connect to a given address, U4 supplies its own connection function to it.
    violation: on save "validation-failed" with code address-not-allowed; on a call "unavailable" with reason connection; on a test the error code address-not-allowed
    source: [FR14.1, FR14.6, Q6]
  - id: BR1.5
    statement: Saving model settings runs the connection test and keeps the settings whatever the result.
    category: policy
    applies_to: [ModelConfig]
    trigger: model settings are saved
    logic: Settings that pass BR1.2 to BR1.4 are saved, then BR4.1 runs and its result becomes the status. A failing test does not undo the save, so an Admin can set up a model while its provider is briefly down; the screen shows the failure and its reason.
    violation: none
    source: [FR12.3, AC6.6.2]
  - id: BR1.6
    statement: Every save records who did it and when on the settings; saves and removals also write one log line.
    category: policy
    applies_to: [ModelConfig]
    trigger: model settings are saved or removed
    logic: Set updatedBy and updatedAt on the settings. Write one structured log line with the organisation, the Admin, the action (saved or removed) and the time. Keys, endpoints' credentials and model output are never part of either.
    violation: none
    source: [FR12.3]

  # BR2 Keys
  - id: BR2.1
    statement: Provider keys are write-only - never returned, shown, logged or exported.
    category: constraint
    applies_to: [ProviderCredential]
    trigger: any read of model settings, any log line, error or export
    logic: Reads of the settings say only whether a key is set and when it was set. No error message, connection test result, log line, metric or export contains a key.
    violation: not applicable (no path returns a key)
    source: [AC6.6.3, NFR6]
  - id: BR2.2
    statement: Keys are stored encrypted with an encryption key set in the server's environment, never in the database.
    category: constraint
    applies_to: [ProviderCredential]
    trigger: a key is saved or used
    logic: Seal each key with authenticated encryption bound to its organisation and credential ids, and record which encryption key version sealed it. Decrypt only inside api, only for the organisation the current call is for, and only for the length of that call.
    violation: a key sealed for one organisation cannot be opened for another; the call returns "unavailable" with reason not-configured
    source: [AC6.6.3, NFR14, Q5]
  - id: BR2.3
    statement: api does not start without an encryption key when stored keys exist, and a key that cannot be opened is treated as missing.
    category: policy
    applies_to: [ProviderCredential]
    trigger: api starts; a call needs a key
    logic: IF stored keys exist AND no encryption key is configured THEN api refuses to start with a plain message. IF a stored key cannot be opened (wrong or retired encryption key) THEN the call returns "unavailable" with reason not-configured, the credential is marked needsReentry (on the call that found it, so a settings read never decrypts anything), and the settings read shows that tier's key as needing to be entered again until a new key is saved.
    violation: startup failure, or "unavailable" not-configured
    source: [NFR10, Q5]
  - id: BR2.4
    statement: Replacing a key replaces it completely; removing the settings deletes their keys.
    category: constraint
    applies_to: [ProviderCredential, ModelConfig]
    trigger: a new key is saved, or the settings are removed
    logic: A new key creates a new credential and deletes the old one in the same change. Removing the settings deletes every credential they used.
    violation: none
    source: [AC6.6.3]

  # BR3 Calls
  - id: BR3.1
    statement: Every model call uses the settings and keys of the organisation it is made for, and only those.
    category: authorization
    applies_to: [ModelCall, ModelConfig]
    trigger: any call to complete or testConnection
    logic: The organisation comes from the request or job context, never from the caller's arguments. Settings and keys of any other organisation are never read.
    violation: not applicable (no argument names an organisation)
    source: [FR6.4, FR12.3, FR14.1, AC6.6.1]
  - id: BR3.2
    statement: Each task uses a fixed tier - summaries and drafting use the light model when one is set; everything else uses the main model.
    category: calculation
    applies_to: [ModelCall]
    trigger: a call is made
    logic: IF the task is summarise or draft AND a light model is set THEN use the light model ELSE use the main model. Extract, answer, contradiction and scenario always use the main model.
    violation: none
    source: [AC6.6.1, Q3]
  - id: BR3.3
    statement: No settings means "unavailable" with reason not-configured; nothing is sent anywhere.
    category: policy
    applies_to: [ModelResult]
    trigger: a call for an organisation with no model settings
    logic: IF the organisation has no ModelConfig THEN return unavailable, reason not-configured, at once. Callers degrade exactly as for any other unavailable reason.
    violation: none
    source: [FR13.2, Q1, Q4]
  - id: BR3.4
    statement: Every call ends in exactly one of ok, invalid-output or unavailable; failures are results, not errors.
    category: policy
    applies_to: [ModelResult]
    trigger: a call finishes or is cut off
    logic: No reply within the timeout gives unavailable/timeout. Failing to connect, or an address refused by BR1.4, gives unavailable/connection. The provider saying it is overloaded or rate limited gives unavailable/rate-limited. A provider refusal, an authentication failure or any other provider fault gives unavailable/provider-error. A reply gives ok or invalid-output (BR3.5).
    violation: none
    source: [NFR10]
  - id: BR3.5
    statement: When the caller gives an output schema, the reply must match it; a reply that does not is invalid-output and is not retried automatically.
    category: validation
    applies_to: [ModelResult]
    trigger: a reply arrives for a call with an output schema
    logic: IF the reply does not parse or does not match the schema THEN return invalid-output with the validation errors (never the reply itself). The caller decides whether to try again.
    violation: invalid-output
    source: [FR6.1, NFR10]
  - id: BR3.6
    statement: A call times out after 30 seconds; a caller may ask for less but not more.
    category: constraint
    applies_to: [ModelCall]
    trigger: a call is made
    logic: Use the caller's timeout when it is between 1 and 30 seconds, otherwise 30 seconds.
    violation: a longer value is reduced to 30 seconds
    source: [NFR10]
  - id: BR3.7
    statement: Prompts, replies and keys are never logged; each call records only what it was and how it went.
    category: constraint
    applies_to: [ModelCall, ModelResult]
    trigger: every call
    logic: Record task, tier, provider, model, duration, outcome, unavailable reason and token counts. Record nothing from the prompt or reply.
    violation: not applicable
    source: [NFR6]
  - id: BR3.8
    statement: Model calls from the worker run in api, through an internal route, for the job's organisation only.
    category: authorization
    applies_to: [ModelCall]
    trigger: a worker job calls the model
    logic: The worker sends the call to an api route served only on the internal address, with the worker's system credential and the job's organisation. api runs the call as in BR3.1 to BR3.7 and returns the same result. The worker waits up to 35 seconds for api, so a call that uses its full 30 seconds still returns its own result; past 35 seconds the worker treats it as unavailable/connection. Keys never leave api. The route answers 404 on any public address.
    violation: '"not-found" on a public address or for an organisation the credential may not act for'
    source: [FR14.1, NFR14, Q7]

  # BR4 Connection test
  - id: BR4.1
    statement: The connection test sends a small fixed request to each set model and reports the first problem in plain words.
    category: policy
    applies_to: [ConnectionTestResult, ModelConfig]
    trigger: settings are saved, or an Admin runs the test
    logic: For the main model, then the light model if set, send a fixed prompt that asks for a small structured reply and check it with BR3.5. Map the outcome to ok or to an error code - address-not-allowed, unreachable, authentication-failed, model-not-found, rate-limited, timeout, invalid-output or provider-error - with a plain message. Set the status to passing when every tested model is ok, otherwise failing.
    violation: none (the result is the answer)
    source: [AC6.6.2, FR12.3]

  # BR5 Hosted and self-hosted
  - id: BR5.1
    statement: The hosted service supplies no model; a new organisation starts with no model settings.
    category: policy
    applies_to: [ModelConfig]
    trigger: an organisation is created
    logic: Create no ModelConfig. Until its Admin sets one up, every call returns unavailable/not-configured (BR3.3) and first-run setup offers the AI model step (FR13.2).
    violation: none
    source: [FR13.2, Q1]
```

## Rules summary

| Group | Rules | What they decide |
|---|---|---|
| Model settings | BR1.1 to BR1.6 | Admins only; main plus optional light model; key or address required; public HTTPS only on the hosted service; save then test; who changed it |
| Keys | BR2.1 to BR2.4 | Write-only; encrypted with an environment key; refuse to start without it; replace and remove |
| Calls | BR3.1 to BR3.8 | The current organisation only; task to tier; not configured; three result kinds; schema check without retry; 30 seconds; nothing from prompts logged; worker calls run in api |
| Connection test | BR4.1 | Fixed small request per model, plain error codes, status |
| Hosted service | BR5.1 | No default model |

## Sources
- `functional-design-questions.md` Q1 to Q8 and the confirmed summary.
- `inception/contract-design/contract-summary.md` (C1 worker access, C5).
- `inception/requirements-analysis/requirements.md` (FR6.1, FR6.4, FR12.3, FR13.2, FR14.1, FR14.6, NFR6, NFR10, NFR14).
- `inception/user-stories/stories.md` (US6.6).
