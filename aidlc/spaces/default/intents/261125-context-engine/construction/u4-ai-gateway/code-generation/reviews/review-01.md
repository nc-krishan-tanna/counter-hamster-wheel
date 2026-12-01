## Review

**Verdict:** READY
**Reviewer:** aidlc-architecture-reviewer-agent
**Date:** 2026-12-01T14:27:36Z
**Iteration:** 1
**Verdict Dictated:** no

### Findings

| ID | Severity | Location | Finding | Required action | Status |
|---|---|---|---|---|---|
| R-01 | Minor | api/src/ai-gateway/settings.ts > `runTest` (lines 181-189) and api/src/ai-gateway/repo.ts > `recordTest` (lines 154-163) | The connection test runs on a snapshot of the settings, then `recordTest` updates whichever settings row exists when the test ends, with no check that it is still the same settings. If an Admin saves again while a test is running (up to 15 seconds), the older test's result and `passing` status are written onto the newer, untested settings. | Make `recordTest` apply only when the settings are unchanged since the test began, for example by matching on `updated_at`. Add a test for a save during a running test. | New |
| R-02 | Minor | worker/src/ai-gateway-client.ts > `complete` (line 62) | Every non-200 answer from api becomes `unavailable/connection`, and C3 `ai_unavailable` defers without counting an attempt. A permanent refusal, such as a 400 for an oversize schema, a 401 for a wrong worker token, or a suspended organisation, would therefore defer the job forever instead of failing it. The rules only specify "api unreachable" or silent for 35 seconds. | Map 5xx, 502/503 and network errors to `connection`. Treat a 400, 401 or 404 as a non-retryable provider-error result (or a logged fault), and test one such status. | New |
| R-03 | Minor | api/src/ai-gateway/settings.ts > `keptCredential` (lines 171-179) | A save with no new key keeps the stored key even when it is flagged `needsReentry`. The Admin can save "successfully" without re-entering the key the system has already said it cannot read, and the tier then fails every call as `not-configured`. | Either refuse a save that keeps a key flagged `needsReentry` (field error on `<tier>.key`), or document the intended behaviour in the functional spec. | New |
| R-04 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u4-ai-gateway/code-generation/code-summary.md > Results | The Construction Verification Command (full container stack and e2e) was not run here, so `e2e/w-ai-settings.u4.test.ts`, the CI changes in `.github/workflows/ci.yml` and `deploy.yml`, and the compose changes are unverified by this review. | Confirm the person's recorded verification command passes in both install shapes before the skeleton or merge approval. | New |

### Validation Tool Results

| Tool | Result | Interpretation |
|---|---|---|
| `npx vitest run --coverage.enabled=false u4.test` | PASS: 13 files, 158 tests passed | Every U4 test passes. |
| Same command with coverage on the U4 paths | Lines 97.29%, statements 93.99%, branches 84.51%, functions 95.41% | Above the team's 80% line floor. Spot-checks found no vacuous assertions (no `.skip`, `.todo`, `expect(true)`). |
| `npm run typecheck` | PASS (api, worker, web, e2e, no errors) | Clean. |
| `npm run lint` | PASS (no output) | Clean, including the new `ai-gateway` index-only boundary rule. |
| Construction Verification Command (container stack, e2e) | Not run | Not expected here; see the last finding. |

### Summary

I tried to break the address guard, key sealing, cross-organisation access and the internal route and could not. The guard pins the checked address with the original TLS name, refuses redirects and caps replies at 1 MB. Keys are sealed with AES-256-GCM bound to the organisation and credential, and never reach logs, the worker or reads. The internal route is limited to the internal address, the worker token and the organisation header, and the tables have grants for `ce_api` only. What remains is four minor items (a stale-test-result race, over-broad `connection` mapping in the worker client, a kept key flagged for re-entry, and the unrun end-to-end check), none of which block a developer from building or shipping this.
