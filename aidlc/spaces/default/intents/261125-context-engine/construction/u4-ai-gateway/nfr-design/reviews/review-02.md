## Review

**Verdict:** READY
**Reviewer:** aidlc-architecture-reviewer-agent
**Date:** 2026-12-01T11:46:20Z
**Iteration:** 2
**Verdict Dictated:** no

### Findings

| ID | Severity | Location | Finding | Required action | Status |
|---|---|---|---|---|---|
| R-01 | Major | aidlc/spaces/default/intents/261125-context-engine/construction/u4-ai-gateway/nfr-design/security-design.md > Module and boundary (worker gateway client) and Access (internal route body) | The worker client is said to implement the same `complete` signature, and the internal route body is "the C5 `complete` input". That input includes `outputSchema`, which the design (and tech-stack-decisions) makes a zod schema. A zod object cannot be sent over HTTP. U9 extraction, the main worker caller, depends on schema-checked output (NFR5.6). As written a developer must guess how the schema reaches `api`, and a guess such as "send JSON Schema and rebuild it" changes what is validated. | State how a schema crosses the internal route: for example a registered schema name, or a JSON Schema converted to zod inside `api`. Say who owns the registry, that an unknown name is a `400`, and that the 1 MB and 4,000-token caps apply on this path. Add a test that a worker call returns `invalid-output` for a bad reply. | Resolved (reviewer) |
| R-02 | Major | aidlc/spaces/default/intents/261125-context-engine/construction/u4-ai-gateway/nfr-design/security-design.md > Keys at rest (Unreadable key) and (Encryption keys) | A key that fails to open once is persistently marked `needs_reentry`, and that mark ends all calls for that credential. The start-up check only tests that the variable has well-formed 32-byte entries, not that stored keys open with it. So a wrong but well-formed value (a typo, a restored old `.env`, one copy of a rolling restart still holding only version 1 after a re-seal to version 2) passes start-up. The first calls then mark every organisation's credentials as needing re-entry, and the mark survives the operator fixing the environment. One bad deploy forces every Admin to re-enter their keys. | Do not make the mark permanent on a single failed open. Either return `not-configured` for that call without writing the flag, or make the flag self-clearing when a later open succeeds. Add a start-up canary that opens one stored key per version and refuses to start if none opens. Cover the mixed-version rolling restart in the rotation test. | Resolved (reviewer) |
| R-03 | Major | aidlc/spaces/default/intents/261125-context-engine/construction/u4-ai-gateway/nfr-design/security-design.md > Limits (connection tests) | The `ai_model_test` limit (10 per organisation per minute) is described only for `POST /settings/ai-model/test`. `PUT /settings/ai-model` also runs the connection test (W1 step 4) and is not limited. An Admin can loop on PUT to make unlimited outbound probes, which is the threat NFR5.7 names. The connection test's two parallel calls also take no call slot, so it can add to the 4-call cap. | Apply `hitLimit` with `ai_model_test` to both the test route and the save's test, and say what a save returns when over the limit. Say whether the test's two calls count against the 4-call slot. Add a test that 11 PUTs in a minute give one `429`. | Resolved (reviewer) |
| R-04 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u4-ai-gateway/nfr-design/security-design.md > Outbound connections (blocked ranges) | The list says "unspecified" but not 0.0.0.0/8, which Linux treats as local. It also omits 192.0.0.0/24, 198.18.0.0/15 and 240.0.0.0/4. The save-time address check that NFR5.4 requires has no owner in this design. Only the call-time guarded fetch is described. | Name 0.0.0.0/8, 192.0.0.0/24, 198.18.0.0/15 and 240.0.0.0/4 as blocked. State that the settings save calls the same resolve-and-check function. | Resolved (reviewer) |
| R-05 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u4-ai-gateway/nfr-design/security-design.md > Untrusted output (prompt helper) | The data-section wrapper has no stated protection against source content that contains the closing delimiter, which would let hostile text break out into the instruction area. | Specify a per-call random boundary or escaping of the delimiter in the helper, and test it. | Resolved (reviewer) |
| R-06 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u4-ai-gateway/nfr-design/security-design.md > Limits and Access (internal route) | `ai_model_test` reuses `hitLimit`, whose windows are fixed to the epoch. "11 tests within a minute give one `429`" is therefore not guaranteed across a window edge. The internal route trusts any `X-Organisation-Id` from the worker credential, so a compromised worker can use any organisation's key. This matches U2's internal routes but is not stated as accepted. | Word the test as "within one window". Record in the design that the worker credential is trusted for any active organisation, as for the other internal routes. | Resolved (reviewer) |
| R-07 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u4-ai-gateway/nfr-design/security-design.md > Keys at rest (Start-up check) | The start-up canary stops `api` if the one credential it opens per version fails. A single tampered or corrupt row would then take the whole service down for every organisation, which is a wider blast radius than the call-time rule of marking only that credential. | Say that a canary failure for a listed version stops start only when no stored credential of that version opens, or that a failing row is skipped for another of the same version before refusing. | New |
| R-08 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u4-ai-gateway/nfr-requirements/tech-stack-decisions.md > Output schemas, and worker/package.json | The tech-stack row says the SDK turns a zod schema into the request, but the worker path now sends JSON Schema. `worker/package.json` does not list zod, though the client must validate with it. | Note the JSON Schema path in the tech-stack row and add zod to the worker dependencies (or confirm it resolves from the shared workspace). | New |

> R-01 Reviewer note: Module and boundary now states the worker client converts the zod schema with `z.toJSONSchema` (api has zod ^4.6.7), sends it in the body (64 KB cap, object only, else 422), api applies the token and size caps, and the client validates against the original zod schema and returns `invalid-output`.

> R-02 Reviewer note: The mark is no longer set for an unlisted version, and start-up now opens one credential per referenced version and refuses to start on a miss. The mixed-version rolling restart is covered by the unlisted-version rule.

> R-03 Reviewer note: Limits now counts both the test route and the save against `ai_model_test`; a save over the limit is stored with status `untested`, and the test's calls do not use call slots.

> R-04 Reviewer note: Blocked list now includes 0.0.0.0/8, 192.0.0.0/24, 198.18.0.0/15 and 240.0.0.0/4, and `checkEndpointAddress` is shared by save and call.

> R-05 Reviewer note: The prompt helper uses a fresh random boundary per call.

> R-06 Reviewer note: The fixed-window edge and the worker-credential trust for any active organisation are both stated as accepted.

### Validation Tool Results

| Tool | Result | Interpretation |
|---|---|---|
| none listed or run | n/a | Document review only; zod version checked in api/package.json. |

### Summary

All six prior findings are resolved in the design. Two Minor points remain, a start-up canary that can take down all organisations on one bad row, and a stale tech-stack line plus a missing worker dependency. Neither blocks implementation.
