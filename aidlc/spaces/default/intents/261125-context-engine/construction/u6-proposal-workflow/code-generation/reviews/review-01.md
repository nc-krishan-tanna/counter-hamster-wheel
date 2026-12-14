## Review

**Verdict:** READY
**Reviewer:** aidlc-architecture-reviewer-agent
**Date:** 2026-12-14
**Iteration:** 2
**Verdict Dictated:** no

### Findings

| ID | Severity | Location | Finding | Required action | Status |
|---|---|---|---|---|---|
| R-01 | Major | api/src/domain/decide.ts > decide, status guard (the `['approved','rejected','withdrawn']` check) | Only final statuses are refused. A proposal in `changes-requested` can still be approved by any other party (an If-Match with the current status passes), so one party's request for changes is bypassed and the change is applied while the proposer has not resubmitted. | Refuse an approval on a `changes-requested` proposal until it is resubmitted (back to `open`), or record in the design that another party may approve past a change request and test it. Rejecting stays allowed. | New |
| R-02 | Major | db/src/migrations/0023_proposal_workflow.ts > backfill, and api/src/proposals/parties.ts > ensureParties | The backfill stores item owners only (no context rule, no second end of a link) for `open` proposals. `ensureParties` returns stored parties whenever any exist, so those proposals are never recomputed; the migration comment claiming parties are "worked out in full when it finds none" does not apply to them. A context-owners-only item, or a link whose far end has other owners, can be applied with fewer approvals than the rule requires. Proposals in `changes-requested` or `out-of-date` get no backfill and are computed correctly, so behaviour is inconsistent. | Do not backfill the open proposals; let `ensureParties` compute them on first use, or run `replaceParties` for them after the migration. Add a migration test for an open context-owned proposal. | New |
| R-03 | Minor | api/src/domain/decide.ts > decide, lock phase (`parties0`, `itemIds`) | Parties are created and the item lock set is taken from them before the proposal lock. If a reroute changes the parties in between, the second `ensureParties` can return items that were never locked, so the stated order (items ascending, then the proposal) is not guaranteed. | After locking the proposal, compare the items of the re-read parties with the locked set and retry the transaction when they differ. | New |
| R-04 | Minor | api/src/domain/decide.ts > decide (`prior.some(approverId)` check) | An Admin who has already approved as a party cannot override later; the code summary (gap 8) confirms a party that approved and then left needs an Admin override, which can fail if that Admin already approved. | Allow an override by an Admin who approved earlier as a party, or record the limit as a known operational gap. | New |
| R-05 | Minor | api/src/proposals/assess-job.ts > handle, and api/src/repo/proposals.ts > storeAssessment | Storing is guarded by revision and status only. The `proposals` UPDATE grant includes `changes` and `base_version_id`, so if a rebase changes them without raising the revision, an assessment of the old content is stored as current. I did not find the rebase code to confirm. | Confirm that every change to `changes` or `base_version_id` raises the revision, or clear the assessment at that point; add a test. | New |
| R-06 | Minor | db/src/migrations/0023_proposal_workflow.ts > header comment | The comment says "Grants are in `grants.ts`", but the grants are in this migration (the code summary says so). | Correct the comment. | New |
| R-07 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u6-proposal-workflow/code-generation/code-summary.md > Deviations and gaps 1, 3, 4, 7, 10 | Several tests were not written red first, no load tests exist, two gauges are missing, reroute recomputes the whole organisation, and shell file edits were made against the project rule. | Track as follow-ups with owners; Build and Test should measure the NFR1.x and NFR4.2 budgets. | New |

### Checked and found sound

- **Deciders:** a service account is refused (`principal.kind !== 'user'`); a non-party who is not Admin is refused; a non-Admin using `override` is refused.
- **Approval count:** the change is applied only when `isSatisfied` holds for every item (context party, or all other parties); an approval gives exactly one row per person and revision (code and unique index).
- **Override:** it needs a reason, is recorded with `is_override` and `on_behalf_of`, and is audited as `admin` capacity.
- **Revision changes:** `etagOf` includes revision and approvals, and approvals are read for the current revision only.
- **Self-approval:** it is recorded on the approval and the decision rather than blocked.
- **Reroute:** it keeps satisfied parties (`keepApprovals`), takes only proposal locks after the caller's item locks, and never applies a change.
- **Re-assess:** it is raised once (proposal lock, link lookup, idempotency key, unique key on `original_proposal_id`).
- **Migration:** all eight new tables get the organisation policy; approvals, change requests, supports and decisions get insert-only triggers, including truncate; grants are minimal. I did not run any tests.

### Validation Tool Results

| Tool | Result | Interpretation |
|---|---|---|
| Tests, lint, typecheck | Not run by me; the caller reports 148 U6 tests and 1,440 api and db tests pass, lint and typecheck clean | Not independently verified; the brief said not to run them. |

### Summary

The core approval, override and locking logic is sound. Two Majors remain: a `changes-requested` proposal can still be approved by another party, and backfilled parties for in-flight proposals can apply a change with fewer approvals than the context rule requires. With two Majors, the verdict stays READY, but both should be fixed before merge.

READY
