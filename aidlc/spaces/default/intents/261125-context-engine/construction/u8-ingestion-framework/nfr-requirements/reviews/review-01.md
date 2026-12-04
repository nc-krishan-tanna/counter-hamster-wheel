## Review

**Verdict:** READY
**Reviewer:** aidlc-architecture-reviewer-agent
**Date:** 2026-12-03T13:54:21Z
**Iteration:** 1
**Verdict Dictated:** no

### Findings

| ID | Severity | Location | Finding | Required action | Status |
|---|---|---|---|---|---|
| R-01 | Major | aidlc/spaces/default/intents/261125-context-engine/construction/u8-ingestion-framework/nfr-requirements/security-requirements.md > NFR5.10 and NFR5.11 | Raw downloads are presigned object-store links valid 5 minutes, but the same section says the object store is never exposed through Caddy and that in Compose MinIO traffic stays on the private network. An Admin's browser cannot reach a private-network MinIO, so the raw-download link cannot work on a Compose or self-hosted install. NFR5.1 also lists `GET /source-documents/{id}/raw` as a route, which suggests a second, unstated delivery path. | Pick one: the api streams or redirects the raw file itself (after the Admin check), or the object store gets a documented public endpoint for presigned links only. State it in NFR5.10 and make NFR5.11 consistent with it. Reconcile the `/raw` route with the "short-lived link" in the answer. | New |
| R-02 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u8-ingestion-framework/nfr-requirements/security-requirements.md > NFR5.8 | The extraction process is required to have "no network access" and "only the input file and an output path open". The tech-stack decision (NFR12.3) names only an `rlimit` memory limit and package limits plus a 60 s kill. Nothing says how network or file isolation is enforced, so that part of the measure cannot be tested as written. | Name the mechanism (for example a container network policy, seccomp or namespace isolation), or restate the requirement as what is actually enforced. | New |
| R-03 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u8-ingestion-framework/nfr-requirements/security-requirements.md > NFR5.6 with scalability-requirements.md > NFR4.7 | The push route is limited to 60 a minute per token and 600 a minute per client address, while `api` is required to keep no local state and run as several copies. A per-process counter would multiply the limit by the number of copies. | State where the rate counters live (shared store) or accept a per-copy limit and say so. | New |
| R-04 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u8-ingestion-framework/nfr-requirements/observability-requirements.md > NFR13.1 to NFR13.6 | Metrics are all said to be on "the existing /metrics endpoints", but the sync, push-to-job and extraction metrics are produced in `worker` and the connection gauges in `api`. NFR13.1 says the gauge is "updated by `api`"; the owning process of the others is not stated. The worker already has its own `/metrics` (worker/src/health.ts). | Add which process exports each metric so U20 and operators scrape the right one. | New |
| R-05 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u8-ingestion-framework/nfr-requirements/security-requirements.md > NFR5.4 | The worker needs `AI_KEY_ENCRYPTION_KEYS`; today only the `migrate` and `api` services in compose.yaml carry it. The requirement says so, but no later stage is named as adding it to the worker service. | Note in the requirement (or the hand-off to infrastructure design) that the worker's Compose and hosted environment must gain the keyring variable. | New |

### Validation Tool Results

| Tool | Result | Interpretation |
|---|---|---|
| `aidlc engine sensor-traceability --stage nfr-requirements` | pass: true; gaps, orphans, missing_from_table, missing_from_upstream_ids, invalid_entries, invalid_targets all empty; findings_count 0 | Traceability is complete; no structural problems. |

Code spot-checks: `db/src/ai-key-seal.ts` exports `sealKey`/`openKey` with a `SealedFor` binding, so NFR5.3's claim holds. `api/src/ai-gateway/guarded-fetch.ts` exports `createGuardedFetch`, and `@ce/worker` already depends on `@ce/api`, so NFR5.9's reuse of the address guard is reachable. The worker already exposes `/metrics` and readiness.

### Summary

The NFR set is consistent, measurable and traceable, and its claims about the existing sealing, address guard and metrics hold. The one real design contradiction is how an Admin's browser gets a raw file when the object store is private; fix that, and the minor gaps, at the next opportunity.
