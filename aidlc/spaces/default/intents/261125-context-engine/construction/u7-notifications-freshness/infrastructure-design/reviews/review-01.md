## Review

**Verdict:** READY
**Reviewer:** aidlc-architecture-reviewer-agent
**Date:** 2026-12-02T15:48:04Z
**Iteration:** 1
**Verdict Dictated:** no

### Findings

| ID | Severity | Location | Finding | Required action | Status |
|---|---|---|---|---|---|
| R-01 | Major | aidlc/spaces/default/intents/261125-context-engine/construction/u7-notifications-freshness/infrastructure-design/monitoring-design.md > Alerts, "Daily check overdue" | The NFR design says that when the overdue gauge cannot be read it reports no sample "so Operation's alert also fires on an absent series". The infrastructure design only says "above 0" and adds a line to the `/alerts` sampler. The existing `report()` in `api/src/alerts.ts` prints `ok` for any missing series, and the uptime workflow only fails on `P1\|P2 firing`. A database read error therefore leaves the missed-check alert silently green, which is the situation the alert exists for. | State in monitoring-design.md how the sampler treats an absent series. For example, when `sys` exists but the series is missing, print `freshness_check_overdue P2 firing`. When `sys` does not exist (U1 plain start), print `ok`. Add a test for both cases to the U7 tests. | New |
| R-02 | Minor | monitoring-design.md > Alerts, plus cicd-pipeline.md > Stage to gate | The first deploy produces a false P2. The gauge counts organisations older than 26 h with no complete run row. Until the first 10-minute tick after 06:00 UTC enqueues and finishes the check, any existing organisation counts as overdue, including the hosted copy's test organisations. The 15-minute uptime probe can fail and page the tech leads on the first deploy of U7. Neither file mentions this. | Add a grace rule, for example not counting organisations until U7's migration is more than 26 h old, or add a note in the runbook and release checklist that the first deploy may show one transient P2. | New |
| R-03 | Minor | cicd-pipeline.md > Stage to gate | The `/alerts` change is an edit to `api/src/alerts.ts`: a new sample field, a new line and a new test. The Uptime row says "no change", which is true for the workflow, but the Unit tests row does not list an alert-line test. The existing `ci.yml` rollback rehearsal (the previous `api` and `worker` images against the new migration) is not mentioned, although the Rollback section claims the previous image "ignores" the new tables and queue. | Add the alert-line test to the Unit tests row. Name the `ci.yml` rollback rehearsal as the check that proves the rollback claim, and confirm it covers a stale `notification` job in the old worker. | New |
| R-04 | Minor | monitoring-design.md > Metrics & KPIs | The new metrics are named `freshness_*` and `notification_*`, but the existing metrics in `api/src/metrics.ts` use the `ce_` prefix, and the table itself uses `ce_kg_*`. | Rename the metrics with the `ce_` prefix, or record why they stay unprefixed. If renamed, update the NFR design and the code in step. | New |
| R-05 | Minor | cicd-pipeline.md > Rollback | After a rollback, queued `notification` emails dead-letter in the old worker as `bad-payload`, so U2's dead-letter alert fires. The text says they "can be retried" but does not say who does it, or that the alert is expected. | Add one line to the rollback runbook: the dead-letter alert is expected after a rollback, and retry the `email.send.dead` jobs after the redeploy. | New |

### Validation Tool Results

| Tool | Result | Interpretation |
|---|---|---|
| Manual check of `db/src/queues.ts` | `JOB_TYPES` is `['email.send', 'user.deactivated']`; `ensureQueue` creates the queue and its dead-letter queue, so adding `freshness.daily-check` works as claimed | Consistent |
| Manual check of `worker/src/mailer/index.ts` | `EMAIL_KINDS` is `invitation`, `verification`, `reset`; an unknown kind is dead-lettered as non-retryable `bad-payload` | Matches the rollback description |
| Manual check of `.github/workflows/uptime.yml` | The alert filter `^[a-z_]+ P[12] firing` matches `freshness_check_overdue`, so no workflow change is needed | Consistent |
| Manual check of `ci.yml` | Mailpit exists in the CI Compose file and a rollback rehearsal step exists | Supports the design; the rehearsal is not referenced in the artifacts |

### Summary

U7 fits the existing pipeline and adds nothing to the infrastructure; the deployment, queue, email-kind and rollback claims all check out against the code. The one real gap is that the missed-check alert goes silent when the gauge cannot be read, which contradicts the NFR design. The remaining findings are minor and can be fixed while building.
