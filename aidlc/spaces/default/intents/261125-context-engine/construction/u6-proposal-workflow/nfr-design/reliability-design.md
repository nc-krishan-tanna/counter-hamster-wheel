# Reliability Design — U6 proposal workflow

How `../nfr-requirements/reliability-requirements.md` is met, and the points the reviews left open. Rule IDs are `BRx.y` in `../functional-design/rules.md`.

## One transaction per action (NFR10.1, NFR10.3, NFR10.5)

Every action that changes a proposal runs in one `withOrganisation` transaction and takes locks in this order: the affected items in ascending id order (`lockItem`), then the proposal (`lockProposal`). Within it, in order: re-read and re-check (authorise, status, ETag, parties); write the approval or request; and, when every item is satisfied, write the decision, call U3's `applyApprovedChange` (with the approvals for the history and the confirmed-replaces version for BR3.2), set the status, and mark other proposals on the same items out of date. Any failure rolls the whole transaction back. A losing concurrent action sees the committed status and gets `409 already-decided` or `412`, never a server error.

Out-of-date marking does not clear earlier approvals; they are cleared by the proposer's rebase or resubmission (a new revision), and until then an approval of the old revision cannot satisfy a party of the new one.

## Assessment is a job (settles review finding on NFR1.1; recorded deviations)

Two deliberate deviations from the approved functional design, recorded so they are not mistaken for oversights: (1) BR4.1 and W1 have the assessment stored with the revision at submit; here it is stored shortly after, and the raise response carries `assessment: null` until then. (2) The "held back" test below is narrower than BR8.3's wording, so a proposal under any context that has a rule is not held back unless a context party can decide it.


Functional design BR4.1 and W1 say each revision "carries U5's assessment". This design reads that as: the assessment is stored per revision, produced by a job rather than inside the request, so a 40-second AI wait never holds a request or a lock. It is a deliberate clarification of how BR4.1 is carried out, not a change to what it asks for.

- Raising, resubmitting and rebasing publish `proposal.reassess` in the same transaction (`queue.enqueue(trx, …)`), payload `{ proposalId, revision }`, idempotency key `<proposalId>:<revision>`. A conversion from the sandbox that brings its own assessment (U17) stores it and publishes nothing.
- A proposal with no stored assessment for its current revision shows "assessing"; the response field is `assessment: null` with `assessmentRevision` behind `revision`.
- The handler calls `ImpactAssessment.assess` outside any transaction, then stores the result in a short transaction only if the proposal still has that revision and is not final (NFR10.3). If the AI model is unavailable it retries by deferring itself (see the job runner section: 5 minutes, 30 minutes, 3 hours, then "unavailable" is stored). The proposal then keeps "assessment unavailable" with its directly linked items; a new revision starts a new run.

## The job runner (settles review finding on jobs; NFR14.1)

`proposal.reassess` runs on its own runner hosted inside `api`, created in `main.ts` beside the U3, U7 and U8 runners (not an `/internal` route, not the worker). The handler uses `api`'s database connection as the other runner handlers do, so `ce_worker` needs no grant, and its long calls do not delay `user.deactivated`.

Wiring that is easy to miss: `proposal.reassess` is added to `JOB_TYPES` in `db/src/queues.ts` (queues are created from that list at start-up, `api` creates none itself); it gets `QUEUE_OPTIONS` with `expireInSeconds` 300 and the default retries, since one assessment is bounded by the AI gateway's own timeout.

The retry chain uses the runner's own mechanism instead of hand-made re-enqueues: when the stored result would be "unavailable" and fewer than 4 tries have been made (counted in `assessment.attempts`), the handler throws `DeferError` with `until` set to 5 minutes, 30 minutes, then 3 hours ahead; the runner reschedules the job without using an attempt. After the third wait it stores "unavailable" and finishes. If a try throws any other error, the handler checks `job.attempts === job.maxAttempts` (the final try) and, if so, stores "unavailable" for that revision before rethrowing, so the screen never says "assessing" for ever; the dead-letter list the operators watch still holds the job.

## Leaving owner (NFR10.4; settles the reroute-coverage Major)

U3's `handleUserDeactivated` stays the only consumer, and it calls an injected `reroute` function (given by `main.ts`, so U3 does not import U6) for each item whose owners it changed, including context items, in the same transaction. It also does so in the "group left with no members" branch, and its item locks are taken once in ascending id order across both loops (both changes made in code generation).

The reroute covers every proposal whose parties could have changed, not only those on the changed item: waiting proposals that affect the item, and waiting proposals whose parties come from it as a context, found through the context chain (the affected item's ancestors, or for a create, the proposal's target context). Create proposals have no item row, so they are found by their target context. It recomputes parties with `approvalPartiesFor`, keeps approvals already given for parties that still exist, and is idempotent.

Lock order stays intact: the handler already holds the changed items' locks; the reroute takes only proposal locks, in ascending proposal id, and no further item locks. Parties are re-read inside the lock at every decision (`security-design.md`), so a proposal a concurrent decision touches first is simply seen with current parties. Raising a proposal and the support step's re-assess request take no item lock at all (they read items and write only proposal rows), so no path takes a proposal lock before an item lock. The ETag is unchanged by a reroute; that is safe because the decision re-reads the parties inside the lock and compares the party set it shows to the caller's by the approval count and revision only for what the caller saw.

## Migration (NFR10.7)

One migration widens the `proposals` and `decisions` checks, relaxes the `item_versions.owners` check as in `security-design.md`, adds the new tables and columns, and adds indexes for `change_requests (proposal_id, revision)`. New columns on existing rows get defaults (`revision` 1, `capacity` null, `is_override` false); existing `open` proposals get their parties written by a backfill in the same migration (U6's computation run per proposal), and existing approved and rejected proposals get none. A test runs the migration on a database seeded with open, approved and rejected proposals and asserts nothing changed and the existing proposal tests pass before and after.

## Re-assess exactly once (NFR10.6)

The support step takes the original proposal's lock before counting; the `reassessment_links` unique key on the original proposal is the backstop, and an insert conflict is treated as "already raised".

## Held back, precisely (residual of review R-04)

A proposal is held back by a context when it is open, changes-requested or out-of-date and one of its parties is a `context` party or the rule is `context-owners-only`. It is rejected by a context rule when the decision's capacity is `context-owner`.

## Sources
- `../nfr-requirements/reliability-requirements.md` (NFR10.1 to NFR10.7).
- `../functional-design/rules.md` (BR2.9, BR3.1, BR3.2, BR4.1, BR4.2, BR6.1, BR8.3, BR8.5).
- `inception/contract-design/contract-summary.md` (C3 `proposal.reassess`, C7).
