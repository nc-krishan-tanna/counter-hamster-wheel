## Review

**Verdict:** READY
**Reviewer:** aidlc-architecture-reviewer-agent
**Date:** 2026-12-02T15:30:24Z
**Iteration:** 1
**Verdict Dictated:** no

### Findings

| ID | Severity | Location | Finding | Required action | Status |
|---|---|---|---|---|---|
| R-01 | Major | aidlc/spaces/default/intents/261125-context-engine/construction/u7-notifications-freshness/nfr-design/reliability-design.md > NFR10.4 and scalability-design.md > NFR4.1 ("The 06:00 schedule is a pg-boss schedule, which fires once however many copies run") | The design rests on a pg-boss cron schedule, but the existing code switches it off: `startBoss` in `api/src/jobs/job-queue.ts` and `setupJobQueue` in `db/src/queues.ts` both pass `schedule: false`. `JOB_TYPES` is only `email.send` and `user.deactivated`, and `api` and `worker` never create queues (queues come only from `setupJobQueue`). A pg-boss cron job also carries no `organisationId`, while the C3 queue wrapper stores and filters on `data.organisationId`, so `freshness.schedule` does not fit the "every job belongs to one organisation" shape. Nothing in the design says how this is resolved, and the "fires once with several copies" claim does not hold under the current config. | State the mechanism: enable scheduling in `api`'s pg-boss only (or use a small org-less wrapper that calls `boss.schedule` and enqueues per organisation through `JobQueue.enqueue`). Add `freshness.schedule` and `freshness.daily-check` to `JOB_TYPES` in the U7 migration or queue setup. Say how the org-less schedule job passes the runner's organisation requirement. | New |
| R-02 | Minor | nfr-design/scalability-design.md > Fan-out; nfr-design/performance-design.md > NFR4.2 | "A large organisation never delays a small one" is not true of the runner. `createRunner` in `api/src/jobs/runner.ts` awaits each job in turn (batch of 5, one loop), so a 50 s daily check delays every other job on that copy, including `user.deactivated`, and up to 4 leased jobs wait behind it. | Correct the claim. Either accept the serial behaviour and note the effect on `user.deactivated` latency, or give the daily check a separate runner or lower batch size. | New |
| R-03 | Minor | nfr-design/logical-components.md > Notifications row; security-design.md > Notify's boundary | `Notify` is created in two places (`main.ts` `u2.services` and the `user.deactivated` handler wiring). It also needs the `JobQueue` for email, and the preferences read. The `Uses` column lists C3 JobQueue but no factory shape or wiring is described. The throw-on-failure rule also means a Notify error blocks opening a support session or recording an ownership change (accepted "by design", but it is not called out as a U2 and U3 behaviour change). | Add one line on the `createNotify({ queue })` factory and wiring at both `main.ts` sites. Record that a Notify failure now fails U2's support-session opening and U3's deactivation job. | New |
| R-04 | Minor | nfr-design/observability-design.md > `freshness_check_overdue_organisations`; security-design.md > Isolation | The overdue gauge is a `SECURITY DEFINER` function in "Tenancy's system schema" but created by U7's migration. In `main.ts`, `sys` exists only when `install` is set. The design does not cover the `ce_system` execute grant, the behaviour at scrape time when `sys` is missing, or what happens if the call fails. | Name the grant and the owning migration. State that the gauge is registered only when `sys` is present and that a failed read leaves the previous value or is skipped. | New |
| R-05 | Minor | inception/contract-design/contract-summary.md (`consumeFreshnessDailyCheck`, "U7 daily staleness run (worker)") | Q4 moved the daily check to `api`; the shared contract still says worker. | Record that the contract summary needs a one-line update (channel consumer is `api`). | New |

### Validation Tool Results

| Tool | Result | Interpretation |
|---|---|---|
| No validation tools listed for this stage | Not run | Checked by hand against `api/src/deps.ts`, `main.ts`, `jobs/runner.ts`, `jobs/job-queue.ts`, `db/src/queues.ts`, `knowledge-graph/deactivation.ts`, `tenancy/services.ts`, `worker/src/mailer/index.ts`. The Notify signature, the call sites, `email.send` enqueue in the caller's transaction and the `EMAIL_KINDS` addition fit the code. |

### Summary

The design is coherent and fits the existing Notify callers, the runner, RLS and the email path. The one real gap is the daily schedule: the code has pg-boss scheduling off and no queue or org-less job path for it, so that mechanism needs to be written down before build.
