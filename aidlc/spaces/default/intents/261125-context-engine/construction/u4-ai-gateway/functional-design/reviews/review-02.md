## Review

**Verdict:** READY
**Reviewer:** aidlc-architecture-reviewer-agent
**Date:** 2026-12-01T11:30:31Z
**Iteration:** 2
**Verdict Dictated:** no

### Findings

| ID | Severity | Location | Finding | Required action | Status |
|---|---|---|---|---|---|
| R-01 | Major | aidlc/spaces/default/intents/261125-context-engine/construction/u4-ai-gateway/functional-design/functional-spec.md > Additive changes to contract C5 | The shared C5 contract says "provider keys come from the secret store", and its diagram shows the worker reaching the model itself. This design keeps keys encrypted in the database (BR2.2) and sends all worker calls through an `api` route (BR3.8). Neither change is listed as additive; the list names only a reason code, `usage`, task-to-tier and an extra C1 route. Callers and later Units reading C5 would be told something false. | Add both changes to the C5 changes list, and state that the contract text (key storage, worker path) is superseded. Or restate them as clarifications the contract owner must accept. | Resolved (reviewer) |
| R-02 | Major | aidlc/spaces/default/intents/261125-context-engine/construction/u4-ai-gateway/functional-design/functional-spec.md > W1 step 5 and Errors table; rules.md > BR1.3, BR1.4, BR1.5, BR4.1 | AC6.6.2 says an invalid endpoint is saved and the connection test fails with a reason. W1 step 5 says "an invalid endpoint therefore saves but comes back failing". Yet BR1.3 refuses a malformed address, and BR1.4 refuses a private address on the hosted service, both with `validation-failed` before any test runs. The test codes `invalid-endpoint` and `address-not-allowed` can therefore never come from a save. The spec contradicts itself, and a developer cannot tell which invalid endpoints are refused and which reach the test. | Decide exactly which invalid endpoints are refused at save and which are saved and tested. Align W1, BR1.3, BR1.4, BR4.1 and the test codes. Where AC6.6.2 is met by a refusal instead of a failed test, say so and name the reason shown. | Resolved (reviewer) |
| R-03 | Major | aidlc/spaces/default/intents/261125-context-engine/construction/u4-ai-gateway/functional-design/rules.md > BR1.6; functional-spec.md > W5 | BR1.6 and W5 write to "the organisation's activity record". No component, entity or contract in `components.md` or `contract-summary.md` defines such a record or an interface to write to it. The only log C1 names is the hosted-only support access log. The write cannot be built as described, and the owning Unit is unnamed. | Name the store and the Unit that owns it and the call U4 makes. Or drop the claim and record only `updatedBy` and `updatedAt` on `ModelConfig`. If a new record is needed, list it as a cross-Unit dependency. | Resolved (reviewer) |
| R-04 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u4-ai-gateway/functional-design/rules.md > BR1.3, BR1.4 | "The supported list" of providers is never defined. Only examples are given. "Hosted service" versus self-hosted is used as a switch in BR1.4 and BR5.1, but no entity, setting or contract names where U4 reads the install mode from. | List the supported provider values. Name the source of the install-mode flag, for example the U2 Tenancy setting. | Resolved (reviewer) |
| R-05 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u4-ai-gateway/functional-design/rules.md > BR1.4 | The per-call "address actually connected to" check is required. Nothing says what happens on HTTP redirects to an internal address, or on IPv4-mapped IPv6 addresses. It is also not shown that the chosen multi-provider library lets the connection be pinned to the checked address. Without that the check can be bypassed by DNS rebinding or a redirect. | State that redirects are refused or re-checked. Say the call must connect to the validated address. Record whether the library supports that or a custom fetch is needed. | Resolved (reviewer) |
| R-06 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u4-ai-gateway/functional-design/entities.md > ModelConfig; rules.md > BR2.3 | The settings read shape is undefined. BR2.3 says the screen shows "key needs to be entered again", yet no attribute holds that state and a plain read would have to attempt decryption. Key status ("set, and when") is also not part of any entity. | Define the GET response shape with per-tier key status (set, set at, needs re-entry). Say whether re-entry is detected on read or on the last call. | Resolved (reviewer) |
| R-07 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u4-ai-gateway/functional-design/functional-spec.md > W4, W6 | The worker client's HTTP timeout is not stated. It must exceed the 30-second call limit or healthy calls will return `unavailable/connection`. The rotation command and the environment format for holding several encryption key versions are not specified, nor how an operator learns that no key uses the old version. | Set the client timeout above 30 seconds, for example 35. Specify the multi-version environment format and the command's report of keys per version. | Resolved (reviewer) |
| R-08 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u4-ai-gateway/functional-design/functional-spec.md > Additive changes to contract C5 (internal route) and W4 | The internal route that the worker calls is never given a path, so the C1 addition cannot be written into the OpenAPI file from this spec alone. | Name the path (for example under the internal prefix) and its request headers when the C1 text is updated with the code. | New |
| R-09 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u4-ai-gateway/functional-design/rules.md > BR2.3 | `needsReentry` is written by a model call, outside the save transaction. Two concurrent calls, or a call racing a save that replaces the key, could mark a freshly saved credential. | State that the flag is set only on the credential id that failed, so a replaced credential is unaffected. | New |

> R-01 Reviewer note: The "Additive changes to contract C5" section now lists both changes as superseding C5 text (keys in the database, worker calls through an `api` route), and adds the C1 internal route and the `/settings/ai-model` GET/PUT/DELETE.

> R-02 Reviewer note: BR1.3 now states which endpoint faults are refused at save (malformed address) and that well-formed but wrong endpoints are saved and fail the test. W1 step 5 and the Errors table agree. `address-not-allowed` as a test code remains reachable through re-resolution at test time (BR1.4).

> R-03 Reviewer note: The claim of an "activity record" is gone. BR1.6 and W5 now use `updatedBy`/`updatedAt` plus one structured log line.

> R-04 Reviewer note: BR1.3 lists the four providers; BR1.4 names `INSTALL_MODE` as the switch source.

> R-05 Reviewer note: BR1.4 now covers redirects (never followed), IPv4-mapped forms, connecting to the checked address, and a custom connection function if the library cannot.

> R-06 Reviewer note: `ModelSettingsView` is defined with per-tier key status. BR2.3 sets `needsReentry` on the failing call so a settings read never decrypts.

> R-07 Reviewer note: The worker client waits 35 seconds (W4, BR3.8). W6 gives the versioned environment list format and a command that reports keys per version.

### Validation Tool Results

| Tool | Result | Interpretation |
|---|---|---|
| traceability.json by hand | AC6.6.1 to AC6.6.3 map to BR1.3, BR1.5, BR2.1, BR2.2, BR3.1, BR3.2, BR4.1, all of which exist | Complete. Reverse entries cover every other rule, except BR1.3 and BR4.1, which are covered above. |
| yaml parse of fenced blocks | Not run | I read both blocks and found no syntax faults. |

### Summary

All seven prior findings are resolved: the C5 supersessions are recorded, the AC6.6.2 save-versus-test split is consistent, and the address check is specified. Only two Minor gaps remain, so a developer could build this Unit from the artifacts.
