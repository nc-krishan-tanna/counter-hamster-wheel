# Entities — U4 AI gateway

The data U4 owns: each organisation's model settings, its encrypted provider keys, and the shapes of a model call and its result. Answers are `Q<n>` in `functional-design-questions.md`. The component is `AIGateway` in `inception/domain-design/components.md` (entity `ModelConfig`); the call shape is contract C5 in `inception/contract-design/contract-summary.md`.

```yaml
entities:
  - name: ModelConfig
    description: One organisation's AI model settings. At most one per organisation; none means "not configured".
    kind: entity (aggregate root)
    identifier: modelConfigId
    attributes:
      - { name: modelConfigId, type: uuid, required: true, unique: true }
      - { name: organisationId, type: uuid, required: true, unique: true, references: Organisation }
      - { name: main, type: ModelChoice, required: true, description: "Used for every task, and for light tasks when no light model is set (Q3)" }
      - { name: light, type: ModelChoice, required: false, description: "Optional cheaper model for summaries and drafting (Q3)" }
      - { name: status, type: enum, required: true, allowed: [untested, passing, failing], default: untested }
      - { name: lastTestedAt, type: timestamp, required: false }
      - { name: lastTestResult, type: ConnectionTestResult, required: false }
      - { name: updatedBy, type: uuid, required: true, references: User, description: "The Admin who last saved it" }
      - { name: updatedAt, type: timestamp, required: true }
    constraints:
      - "Belongs to exactly one organisation and is only ever read for that organisation (NFR14)"
      - "Deleting it deletes its credentials; the organisation is then not configured"
    relationships:
      - { to: Organisation, cardinality: "1 to 0..1", direction: "ModelConfig -> Organisation" }
      - { to: ProviderCredential, cardinality: "1 to 0..2 (one per choice that has a key)", direction: "ModelChoice -> ProviderCredential" }

  - name: ModelChoice
    description: Which model one tier uses and how to reach it.
    kind: value object
    attributes:
      - { name: connection, type: enum, required: true, allowed: [provider, openai-compatible], description: "provider = a hosted provider the multi-provider library supports; openai-compatible = any endpoint speaking that API, including self-run open-source models (Q2, Q8)" }
      - { name: provider, type: enum, required: "when connection = provider", allowed: [anthropic, openai, google, mistral], description: "Other providers that offer an OpenAI-compatible API use connection openai-compatible with a key" }
      - { name: endpoint, type: url, required: "when connection = openai-compatible", max: 2048 }
      - { name: model, type: string, required: true, min: 1, max: 200, description: "The provider's model name" }
      - { name: credentialId, type: uuid, required: "when connection = provider; optional for openai-compatible", references: ProviderCredential }

  - name: ProviderCredential
    description: A provider key or endpoint token, stored encrypted and never returned (Q5, AC6.6.3).
    kind: entity (inside the ModelConfig aggregate)
    identifier: credentialId
    attributes:
      - { name: credentialId, type: uuid, required: true, unique: true }
      - { name: organisationId, type: uuid, required: true, references: Organisation }
      - { name: ciphertext, type: bytes, required: true, description: "Authenticated encryption of the key, bound to organisationId and credentialId" }
      - { name: encryptionKeyVersion, type: integer, required: true, min: 1, description: "Which environment encryption key sealed it, so keys can be rotated" }
      - { name: createdBy, type: uuid, required: true, references: User }
      - { name: createdAt, type: timestamp, required: true }
      - { name: needsReentry, type: boolean, required: true, default: false, description: "Set when a call could not decrypt it (BR2.3); cleared by replacing the key" }
    constraints:
      - "Never returned by any API, tool or screen; the settings show only that a key is set and when"
      - "Replacing a key creates a new credential and deletes the old one"

  - name: ConnectionTestResult
    description: The outcome of the last connection test.
    kind: value object
    attributes:
      - { name: outcome, type: enum, required: true, allowed: [ok, error] }
      - { name: tier, type: enum, required: true, allowed: [main, light] }
      - { name: code, type: enum, required: "when outcome = error", allowed: [address-not-allowed, unreachable, authentication-failed, model-not-found, rate-limited, timeout, invalid-output, provider-error] }
      - { name: message, type: string, required: "when outcome = error", max: 500, description: "A plain reason for the Admin; never contains the key or model output" }
      - { name: durationMs, type: integer, required: true, min: 0 }

  - name: ModelSettingsView
    description: What a settings read returns (C1 GET /settings/ai-model). Built from ModelConfig without decrypting anything.
    kind: value object (read model)
    attributes:
      - { name: main, type: "ModelChoice without credentialId, plus keyStatus", required: true }
      - { name: light, type: "ModelChoice without credentialId, plus keyStatus", required: false }
      - { name: keyStatus, type: object, required: true, description: "Per tier: set (boolean), setAt (timestamp), needsReentry (boolean)" }
      - { name: status, type: enum, required: true, allowed: [untested, passing, failing] }
      - { name: lastTestedAt, type: timestamp, required: false }
      - { name: lastTestResult, type: ConnectionTestResult, required: false }
      - { name: updatedBy, type: uuid, required: true }
      - { name: updatedAt, type: timestamp, required: true }

  - name: ModelCall
    description: One request from another Unit (C5 complete). Not stored.
    kind: value object
    attributes:
      - { name: task, type: enum, required: true, allowed: [extract, answer, summarise, contradiction, scenario, draft] }
      - { name: prompt, type: text, required: true }
      - { name: outputSchema, type: schema, required: false }
      - { name: timeoutMs, type: integer, required: false, default: 30000, min: 1000, max: 30000 }

  - name: ModelResult
    description: What every call returns (C5 Result). Not stored.
    kind: value object
    attributes:
      - { name: status, type: enum, required: true, allowed: [ok, invalid-output, unavailable] }
      - { name: output, type: any, required: "when status = ok" }
      - { name: detail, type: string, required: "when status = invalid-output", description: "Validation errors; no model output" }
      - { name: reason, type: enum, required: "when status = unavailable", allowed: [not-configured, timeout, connection, rate-limited, provider-error] }
      - { name: usage, type: object, required: false, description: "Input and output token counts when the provider reports them" }
```

## Summary

| Entity | Kind | What it is |
|---|---|---|
| ModelConfig | Aggregate root, stored | An organisation's model settings: a main model, an optional light model, and the last connection test |
| ModelChoice | Value object | One tier's provider or OpenAI-compatible endpoint, model name and key |
| ProviderCredential | Entity, stored | An encrypted key, write-only |
| ConnectionTestResult | Value object | The last test's outcome and plain reason |
| ModelSettingsView | Read model | What a settings read returns: choices, per-tier key status (set, when, needs re-entry), test status; never a key |
| ModelCall / ModelResult | Value objects, not stored | The C5 call and its three result kinds; `not-configured` is a new `unavailable` reason (Q4) |

U4 stores nothing else: prompts, outputs and model replies are never kept or logged (NFR6).

## Sources
- `functional-design-questions.md` Q1 to Q8 and the confirmed summary.
- `inception/domain-design/components.md` (AIGateway, ModelConfig).
- `inception/contract-design/contract-summary.md` (C5).
- `inception/requirements-analysis/requirements.md` (FR6.4, FR12.3, NFR6, NFR14).
