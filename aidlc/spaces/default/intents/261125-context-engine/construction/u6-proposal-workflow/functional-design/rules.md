# Business Rules — U6 proposal workflow

The decision logic of proposals: who may raise one, how it is routed and decided, how change requests, withdrawal, out-of-date proposals and overrides work, what is assessed, how waiting proposals are rerouted, and how supporters, gap requests and drafts behave. Rule IDs are local to this Unit. They follow `unit-of-work.md`, `requirements.md` and `components.md`. Answers are `Q<n>` in `functional-design-questions.md`.

```yaml
rules:
  # BR1 Raising proposals and drafts
  - id: BR1.1
    statement: Only Contributors, Approvers and Admins, and service accounts with a Contributor role or above, may raise a proposal or a draft.
    category: authorization
    applies_to: [Proposal, Draft]
    trigger: create draft, create proposal, MCP propose
    logic: IF the caller's role is Reader THEN refuse. An agent proposes through a service account with the same check.
    violation: "403 forbidden"
    source: [AC2.2.3, AC2.11.3, FR3.2]
  - id: BR1.2
    statement: A change to an existing item needs a reason.
    category: validation
    applies_to: [Proposal]
    trigger: submit a change, archive, link or unlink proposal
    logic: IF the reason is empty or only spaces THEN refuse and ask for one.
    violation: "422 reason-required"
    source: [AC2.2.2, AC2.12.1, FR2.1]
  - id: BR1.3
    statement: A new item needs a title, a type and content; every missing field is named and the person's text is kept.
    category: validation
    applies_to: [Proposal, Draft]
    trigger: submit a create
    logic: IF a required field is missing THEN refuse and list each missing field by name; nothing the person typed is discarded, and a draft keeps it.
    violation: "422 validation-failed with one entry per field"
    source: [AC2.1.2]
  - id: BR1.4
    statement: A create or change proposal changes nothing live until it is approved, and shows its origin.
    category: constraint
    applies_to: [Proposal]
    trigger: submit
    logic: The proposal is stored with status open, origin (person, extraction or ai-agent) and proposer; items, versions and links are untouched. A proposal from an agent therefore leaves knowledge unchanged until a person approves.
    violation: none (constraint)
    source: [AC2.1.1, AC2.2.1, AC2.11.1, AC2.11.2, AC2.3.3, FR3.1, FR3.2]
  - id: BR1.5
    statement: A new item with no owner is marked "unowned" when it is approved.
    category: constraint
    applies_to: [Proposal]
    trigger: approval of a create with no owners
    logic: IF a create is approved with an empty owner list THEN the item is stored with no owners and shown as unowned (FR1.4). Today the database requires at least one owner on a version and the writer refuses a version with none, so this Unit changes both, for a create only - the version's owner list may be empty, and the writer's "no owners left" error stays for a change that would remove the last owner of an owned item. Both changes are U3 files and are named in the code plan.
    violation: none (constraint)
    source: [AC2.1.3, FR1.4]
  - id: BR1.6
    statement: A proposal to archive an item, or to add or remove a link, is an ordinary proposal; there is no delete.
    category: policy
    applies_to: [Proposal]
    trigger: archive, add-link, remove-link
    logic: Archiving is a change whose status is archived, applied through U3 so history stays viewable and linked items show the link as archived. A link proposal assesses and is approved by the owners of both ends. No route deletes an item or its history.
    violation: none (constraint)
    source: [AC2.12.1, AC2.12.2, AC2.12.3, AC2.14.1, AC2.14.2, AC2.14.3]
  - id: BR1.7
    statement: A draft is private to its creator and becomes a proposal only when submitted.
    category: policy
    applies_to: [Draft]
    trigger: save draft, submit draft
    logic: Only the creator can read, change, submit or delete a draft. Submitting runs BR1.1 to BR1.4 and removes the draft in the same step.
    violation: "404 not-found for anyone else"
    source: [AC2.1.2, FR3.1]

  # BR2 Routing and deciding
  - id: BR2.1
    statement: The people who may approve a proposal are those who can satisfy one of its required parties (BR2.2), whatever their role; for an unowned item, Approvers and Admins.
    category: authorization
    applies_to: [Proposal, Approval]
    trigger: approve, reject, request changes
    logic: IF the caller can satisfy none of the proposal's still-open parties and is not an Admin THEN refuse. A Contributor who owns the item is accepted; a Contributor on an unowned item is refused. Who can satisfy a party comes from U3's approvers-for operation, which U6 asks for each affected item, and which already applies the context's approval rule.
    violation: "403 not-an-approver"
    source: [AC2.4.3, AC2.4.4, AC2.5.1, AC2.5.2, AC2.5.3, FR3.3]
  - id: BR2.2
    statement: Every required party must approve; any one rejection rejects the proposal.
    category: constraint
    applies_to: [Proposal, Approval, ApprovalParty]
    trigger: submission and each approval or rejection
    logic: |
      A party is one owner entry of an affected item (a person, or a group counted once). For a link proposal both items are affected, so each end's owners are parties. An item with no people behind its owners has one party, the pool of Approvers and Admins. A party is satisfied by any person U3 lists as able to approve for it (a person owner, any active member of a group, any Approver or Admin for the pool; where a context's rule widens or replaces the item's owners, U3's list says so). The parties are worked out when the proposal is submitted and again on each resubmission, and stored as ApprovalParty rows so the inbox and the decision read the same set. The change is applied only when every party has an approval for the current revision; the first rejection ends the proposal as rejected. A person who satisfies two parties at once approves both in one decision.
    violation: none (constraint)
    source: [FR3.3, AC2.4.1]
  - id: BR2.3
    statement: A decision records who proposed, who approved, when and why.
    category: policy
    applies_to: [Decision, Approval]
    trigger: final approval, rejection
    logic: The version written by U3 names the proposer and the approver whose decision completed it; every other approver is recorded in the Approval rows and shown with it in the history. Each carries the time and reason; a rejection keeps the approver's reason in the history. U3's writer keeps its single approved-by and gains the list of approvals to put in the history (an additive change, named in the code plan).
    violation: none (constraint)
    source: [AC2.4.1, FR2.1, FR2.3]
  - id: BR2.4
    statement: Approving your own proposal is allowed, applied, and marked "self-approved"; an approval by anyone else is not marked.
    category: policy
    applies_to: [Approval, Decision]
    trigger: an approval where the approver is the proposer
    logic: Set isSelfApproval on that approval; the version carries the self-approved flag when any approval on it was by the proposer, and the timeline shows which. Leave it off for everyone else's approvals. A proposer who is one of several owners is flagged only for their own approval.
    violation: none (constraint)
    source: [AC2.6.1, AC2.6.2, AC2.6.3]
  - id: BR2.5
    statement: An Admin may approve or reject in place of owners only with a reason; one override stands in for every owner who has not yet approved.
    category: authorization
    applies_to: [Approval, Decision]
    trigger: an Admin who is not a required owner decides
    logic: IF the reason is empty THEN refuse. Otherwise the decision is applied as if every party not yet satisfied had decided the same way, marked "Admin override" with the reason, with onBehalfOf listing the owners overridden, and each of those owners is notified. An Admin who is themselves an owner satisfies their own party with an ordinary approval (no reason needed, not an override); an override is only the part that decides for others, and it still needs the reason.
    violation: "422 reason-required"
    source: [AC2.7.1, AC2.7.2, AC2.7.3, Q2]
  - id: BR2.6
    statement: A rejection needs a reason.
    category: validation
    applies_to: [Decision]
    trigger: reject
    logic: IF the comment is empty THEN refuse and ask for one.
    violation: "422 reason-required"
    source: [AC2.4.2, FR2.3]
  - id: BR2.7
    statement: Request changes keeps the proposal alive; the proposer edits and resubmits the same proposal, and earlier approvals are cleared.
    category: constraint
    applies_to: [Proposal, ChangeRequest, Approval]
    trigger: request changes; resubmit
    logic: A change request needs a reason and moves the proposal to changes-requested, storing a ChangeRequest. Only the proposer may then edit it, and also an out-of-date proposal (a rebase onto the current version, BR3.1). A resubmission replaces the changes and the base version, raises the revision, clears approvals of earlier revisions, works the parties out again (BR2.2), re-runs the assessment (BR4.1) and returns the status to open. The change requests stay in the history.
    violation: "422 reason-required; 403 when someone else tries to edit"
    source: [FR3.4, FR2.3, Q1]
  - id: BR2.8
    statement: The proposer may withdraw their own proposal until it is decided.
    category: authorization
    applies_to: [Proposal]
    trigger: POST withdrawal
    logic: IF the caller is the proposer AND the status is open, changes-requested or out-of-date THEN the status becomes withdrawn, the proposal leaves every inbox and the history records the withdrawal. A decided proposal, or anyone else's, is refused.
    violation: "409 already-decided; 403 forbidden"
    source: [AC2.13.1, AC2.13.2, AC2.13.3, FR3.1]
  - id: BR2.9
    statement: Only one decision is accepted on a proposal.
    category: constraint
    applies_to: [Proposal, Decision]
    trigger: simultaneous or repeated decisions
    logic: Every action that changes a proposal (approve, reject, request changes, resubmit, withdraw, override) takes the lock of each affected item in ascending item id order, then the proposal's lock, so decisions queue and two link proposals over the same pair of items cannot deadlock. Support takes only the proposal lock. The proposal ETag carries id, status, revision and the number of approvals so far (today's ETag has only id and status, so a resubmitted revision would look unchanged); the second decision, or one whose ETag is stale, is refused.
    violation: "409 already-decided; 412 precondition-failed"
    source: [AC2.8.2]
  - id: BR2.10
    statement: A decided proposal is final.
    category: constraint
    applies_to: [Proposal]
    trigger: any change to an approved, rejected or withdrawn proposal
    logic: Refuse every edit, decision and withdrawal on it. The one exception is support on a rejected proposal (BR8.1), which only feeds the re-assess loop and changes nothing about the proposal.
    violation: "409 already-decided"
    source: [AC2.13.2, FR3.1]
  - id: BR2.11
    statement: An Admin may withdraw a proposal whose proposer has been deactivated.
    category: authorization
    applies_to: [Proposal]
    trigger: POST withdrawal by an Admin
    logic: IF the proposer is deactivated AND the status is not final THEN an Admin may withdraw it, with the same effect as BR2.8. Such a proposal can still be decided by its approvers; it just cannot be resubmitted, so one in changes-requested waits for an Admin to withdraw it.
    violation: "403 forbidden"
    source: [AC2.13.1, FR3.1]

  # BR3 Out of date
  - id: BR3.1
    statement: A proposal whose item changed after it was written is marked out of date and shows both versions.
    category: constraint
    applies_to: [Proposal]
    trigger: another proposal on the item is approved; a decision on a proposal whose base is no longer current
    logic: Mark every other open or changes-requested proposal on the item out-of-date (a link proposal for either end, a re-assess proposal never); opening one shows the proposal's base version and the current version side by side. An out-of-date proposal is not a dead end: its proposer may rebase it, which is a resubmission (BR2.7) against the current version that returns it to open with a new revision.
    violation: none (constraint)
    source: [AC2.8.1, FR3.5]
  - id: BR3.2
    statement: Approving an out-of-date proposal requires the approver to confirm that it replaces what is live now.
    category: validation
    applies_to: [Proposal, Decision]
    trigger: approve on an out-of-date proposal
    logic: IF the request does not carry winningVersionId equal to the item's current version THEN refuse. Naming the current version means "my proposal's text replaces this version"; the approver who wants to keep what is live rejects instead. U3's apply-approved-change today refuses whenever the base version moved, so it gains an optional confirmed-replaces version (an additive change named in the code plan); with it the proposal applies on top of the current version, and the decision records the confirmation.
    violation: "409 proposal-out-of-date until winningVersionId is given and current"
    source: [AC2.8.3, FR3.5]

  # BR4 Assessment
  - id: BR4.1
    statement: Each revision of a proposal carries U5's assessment.
    category: calculation
    applies_to: [Proposal]
    trigger: submit, resubmit
    logic: Call the impact assessment with subject proposal and the revision, store the result as returned, and show the affected items, the risk level and its reasons. A conversion from the sandbox may hand in its existing assessment instead.
    violation: none (the result is stored whatever its status)
    source: [AC2.9.1, AC2.9.2, FR4.1, FR4.2]
  - id: BR4.2
    statement: When the assessment is unavailable the proposal says so and still lists directly linked items, and the assessment is retried later.
    category: policy
    applies_to: [Proposal]
    trigger: a stored assessment with status contradiction-check-unavailable
    logic: Show "assessment unavailable" with the directly linked items; publish a proposal.reassess job that assesses again and stores the new result only if the proposal's revision is unchanged.
    violation: none (degraded result)
    source: [AC2.9.3, FR4]

  # BR5 Inbox
  - id: BR5.1
    statement: The Reviews inbox lists proposals, and "mine" means proposals waiting for my approval.
    category: policy
    applies_to: [Proposal]
    trigger: GET /proposals
    logic: "Mine" returns open or out-of-date proposals where the caller is a required approver who has not yet approved; the list shows each proposal's origin; with none it says nothing waits.
    violation: none
    source: [AC2.3.1, AC2.3.2, AC2.3.3, FR3.6]

  # BR6 Leaving owners
  - id: BR6.1
    statement: When an owner is deactivated, proposals waiting for that owner move to Approvers and Admins and Approvers are notified.
    category: policy
    applies_to: [Proposal, Approval]
    trigger: U3's user-deactivated handling, after it removes the person from an item's owners
    logic: U3 already consumes the event, removes the person from owners and notifies Approvers about items left unowned; U6 adds no second consumer. U3's handler calls U6 in the same transaction with the item ids it changed. For each open, changes-requested or out-of-date proposal on those items, U6 works the parties out again (BR2.2): the party for the departed owner disappears, the other owners' parties stay, and an item left with no owners gets the Approver and Admin pool as its one party. An approval the person already gave stays and still counts. A create proposal that names the person as a new owner keeps them in its changes; U3 drops inactive owners when it applies the change. The notice to Approvers is U3's, so none is sent twice.
    violation: none
    source: [AC5.5.1, AC5.5.2, FR1.4, FR3.3]
  - id: BR6.2
    statement: An Approver can take ownership of an unowned item through an ordinary proposal.
    category: policy
    applies_to: [Proposal]
    trigger: a change proposal whose owners include the proposer
    logic: Approved by the BR2.1 rule for an unowned item; once approved the item is owned again.
    violation: none
    source: [AC5.5.3]

  # BR7 Gap requests
  - id: BR7.1
    statement: Raising a gap needs the person to accept; declining creates nothing.
    category: policy
    applies_to: [GapRequest]
    trigger: POST /gap-requests
    logic: A gap is created only by an explicit request carrying an Idempotency-Key; the same key returns the first gap. Declining sends no request.
    violation: none
    source: [AC4.4.1, AC4.4.3]
  - id: BR7.2
    statement: A gap goes to the owners of the nearest context, or to any Approver or Admin when there is none or it is unowned, as an inbox entry that can be accepted or dismissed with a reason.
    category: policy
    applies_to: [GapRequest]
    trigger: gap created, decided
    logic: Accepting opens a draft prefilled with the question and links the gap to it; dismissing needs a reason. It appears as an unowned-item request for Approvers.
    violation: "422 reason-required when dismissing without one"
    source: [AC4.4.2, FR8.2, Q4]

  # BR8 Supporters and the re-assess loop
  - id: BR8.1
    statement: Any member may support a proposal once, with an optional comment; support never approves.
    category: constraint
    applies_to: [Support]
    trigger: POST support
    logic: One support per person per proposal; a second is refused. Support is accepted while a proposal is open, changes-requested, out-of-date or rejected, and refused once it is approved or withdrawn (BR2.10); a rejected proposal takes support only so the re-assess loop can reach its threshold.
    violation: "409 conflict"
    source: [FR3.7, Q3]
  - id: BR8.2
    statement: A proposal shows its weight: supporters by role and team, and a role-weighted score (Admin 3, Approver 2, others 1).
    category: calculation
    applies_to: [Support]
    trigger: GET /proposals/{proposalId}
    logic: Count supports by the role kept at the time and by team; the score is the sum of the weights.
    violation: none
    source: [FR3.7, Q3]
  - id: BR8.3
    statement: A proposal held back or rejected by a higher-level context's approval rule that reaches the threshold raises a re-assess request to that context's owners.
    category: policy
    applies_to: [ReassessmentLink, Proposal]
    trigger: a support is added to a proposal
    logic: |
      "Held back" means the proposal is open, changes-requested or out-of-date and U3's approvers-for names a governing context for it. "Rejected by a context rule" means it was rejected by a person who decided as an owner of that governing context (the decision records that capacity). IF either holds AND the supporter count reaches the threshold (BR8.4) AND no ReassessmentLink exists (BR8.5) THEN raise a proposal of kind reassess: item the governing context, base its current version, proposer the system (origin system), changes holding the original proposal id and its supporters' comments, reason "Supporters ask for this context to be re-assessed". Its one party is that context's owners. Approving it records that they re-assessed; it applies no version and is never marked out of date (BR3.1). The proposal and decision tables gain the values system, reassess and a decider capacity (owner, context-owner, approver or admin).
    violation: none
    source: [FR3.8, Q3]
  - id: BR8.4
    statement: The threshold is the smaller of 5 supporters and 10% of active people by default, and Admins can change both numbers.
    category: constraint
    applies_to: [SupportSettings]
    trigger: GET and PUT settings
    logic: Active people are the organisation's users whose status is active (service accounts excluded). The threshold is the smaller of the supporter count and the percentage of active people rounded up, and never below 1. Only an Admin reads or saves the settings; a count below 1 or a percentage outside 1 to 100 is refused.
    violation: "403 forbidden; 422 validation-failed naming the field"
    source: [FR3.8, Q3]
  - id: BR8.5
    statement: A proposal raises at most one re-assess proposal.
    category: constraint
    applies_to: [ReassessmentLink]
    trigger: a further support after the threshold is reached
    logic: IF a ReassessmentLink exists for the proposal THEN do nothing. The link table has a unique constraint on the original proposal, and the link is made while holding the original proposal's lock, so two supports arriving together raise one request.
    violation: none
    source: [FR3.8]

  # BR9 Waiting
  - id: BR9.1
    statement: An undecided proposal stays open until decided or withdrawn and shows how long it has waited.
    category: policy
    applies_to: [Proposal]
    trigger: every read
    logic: No timer closes a proposal; the list and the page show the time since it was raised. Reminders are U7's.
    violation: none
    source: [Q5, FR3.6]
```

## Summary

| Group | Rules | What they decide |
|---|---|---|
| Raising | BR1.1 to BR1.7 | Contributor and above; reason and field checks; nothing live until approved; unowned marking; archive and links; private drafts |
| Routing and deciding | BR2.1 to BR2.11 | Who approves; all parties; self-approval flag; Admin override; reasons; request changes; withdraw; one decision only; final once decided; Admin withdraws for a departed proposer |
| Out of date | BR3.1 to BR3.2 | Marking and both versions; the approver names the winner |
| Assessment | BR4.1 to BR4.2 | Stored per revision; unavailable is shown and retried |
| Inbox | BR5.1 | "Mine" and origin |
| Leaving owners | BR6.1 to BR6.2 | Waiting proposals move to Approvers; ownership taken by proposal |
| Gap requests | BR7.1 to BR7.2 | Accept to raise; routing and accept or dismiss |
| Supporters | BR8.1 to BR8.5 | Support once; weight; re-assess loop; threshold; once only |
| Waiting | BR9.1 | No automatic expiry |
