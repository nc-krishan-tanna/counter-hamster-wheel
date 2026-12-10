## Review

**Verdict:** READY
**Reviewer:** aidlc-architecture-reviewer-agent
**Date:** 2026-12-10T11:52:45Z
**Iteration:** 1
**Verdict Dictated:** no

### Findings

| ID | Severity | Location | Finding | Required action | Status |
|---|---|---|---|---|---|
| R-01 | Major | aidlc/spaces/default/intents/261125-context-engine/construction/u17-simulation/nfr-design/security-design.md > Settled points: Created-item id, Repeat of a conversion | The design says the proposal path has an "inside-a-transaction part" that can take an optional caller-supplied id. In `api/src/domain/propose.ts` there is none: `propose()` opens its own `withOrganisation` transaction, computes `requestHash(input)` itself and always uses `randomUUID()` for a create. Calling it once per change would give N transactions, which contradicts the "one transaction, rolls back as a whole" conversion in logical-components.md. The repeat design also needs a request hash of sandbox id, reason and position, but `propose()` has no way to be given a hash. | State that the transaction body of `propose()` is extracted into a function that takes an open transaction and accepts an optional create id and an optional request-hash override, with `propose()` calling it unchanged. Name that as a change to existing code, with a test that existing callers are unaffected. | New |
| R-02 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u17-simulation/nfr-design/security-design.md > Settled points: Expiry sweep, Repeat of a conversion | The sweep is called a single idempotent delete with no lock, and two copies of `api` may run it. Nothing says what happens when the sweep, or two concurrent conversions with the same key, meet the same sandbox. The sweep also does not say whether it covers suspended organisations. | Say that conversion reads the sandbox row with a lock (for example `FOR UPDATE`) and rechecks `expires_at` in that transaction. Say which organisations the sweep lists. | New |
| R-03 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u17-simulation/nfr-design/traceability.json > upstream_ids | The traceability file lists only the nine security IDs, while logical-components.md also maps NFR4.1, NFR10.1, NFR12.1 and NFR13.1 to components. Those requirements have no design row in security-design.md except the metric names. | Add a short design line or a traceability entry for NFR4.1, NFR10.1 and NFR13.1, or state that they are covered by logical-components.md. | New |

### Validation Tool Results

| Tool | Result | Interpretation |
|---|---|---|
| Read-only check of `api/src/access/rate-limits.ts` | `assessmentPreview` is 60 s window, max 30; table is `as const`, so `scenario_run` (60 s, 10) fits the same table and shared counter. | The unstated-numbers finding is closed. |
| Read-only check of `api/src/freshness/start-timer.ts` and `main.ts` | The timer comment says the pg-boss cron is off; `main.ts` starts `startFreshnessTimer` and `startIngestionScheduler`; ticks run per organisation and are idempotent. | The expiry sweep design matches the existing pattern, and two copies are safe. |
| Read-only check of `api/src/metrics.ts` and `ai-gateway/complete.ts` | Metrics all use the `ce_` prefix. `MAX_TIMEOUT_MS` is 30000 and a timeout returns `unavailable`. `scenario` is already in `TASKS`. `promptWithData(instructions, content)` uses a random boundary. | The metric-prefix and model-timeout points are closed. The timeout test relies on U4's stub provider. |
| Read-only check of `api/src/domain/propose.ts` and `repo/proposals.ts` | There is no transaction-level function. A create id is always `randomUUID()`. The hash is derived inside `propose()`. A different hash under the same key throws a conflict, and the lookup is scoped by `proposer_id` and key. | The key-by-position replay lookup works without the sandbox. The created-item id and hash override are not yet possible; see the Major finding. |
| Traceability | All nine NFRs in security-requirements.md have a design row and a traceability entry. | Every NFR in security-requirements.md is covered. |

### Summary

Every NFR in security-requirements.md has a concrete design, and the settled points close the rate-limit numbers, the expiry sweep, the `ce_` metric names, the model timeout and the replay lookup after the sandbox is deleted. One real gap remains: the claimed transaction-level proposal function, with a caller-supplied id and hash, does not exist and must be named as a refactor. That gap blocks neither the verdict (one Major, within the allowed two) nor the design.
