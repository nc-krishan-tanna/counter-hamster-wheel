# Functional Specification — U6 proposal workflow

U6 implements stories US2.1 to US2.9 and US2.11 to US2.14 (propose, route, decide, override, out-of-date, assess, agent proposals, archive, withdraw, links), US4.4 (gap requests) and US5.5 (reassign a departed owner's items) from `inception/user-stories/stories.md`, for FR1.4, FR2.1, FR2.3, FR3.1 to FR3.8 and FR8.2 in `requirements.md`. It is the U6 unit of `unit-of-work.md` and the ProposalWorkflow building block of `components.md`, inside `api`. It extends what U1 and U3 already built (raise a proposal, decide it in one transaction, mark siblings out of date, apply through U3) and uses U5's assessment. U19 builds the screens and U15 the MCP tool. Entities are in `entities.md`, rules in `rules.md`; answers are `Q<n>` in `functional-design-questions.md`.

## Decisions taken in this stage

| Decision | From |
|---|---|
| Request changes keeps the proposal open as "changes requested"; the proposer edits and resubmits the same proposal; earlier approvals are cleared | Q1 |
| One Admin override stands in for every owner who has not yet approved; the history lists who was overridden | Q2 |
| Supporters, weight and the re-assess loop are built in this Unit, with a default threshold and an Admin setting | Q3 |
| A gap goes to the nearest context's owners, or to Approvers and Admins; it can be accepted into a draft or dismissed with a reason | Q4 |
| Proposals never expire automatically; the waiting time is shown | Q5 |

## Additive changes to contracts

C1 already names the decision route (approve, request changes, reject, override, `winningVersionId`), withdrawal, `POST /gap-requests`, `POST /drafts` and the proposal statuses in `contract-summary.md`; this Unit builds those and adds only:

- C1 routes: `PUT /proposals/{proposalId}` (the proposer resubmits after a change request or rebases an out-of-date proposal, BR2.7), `POST /proposals/{proposalId}/support`, `GET`/`PUT /settings/support` (Admin), `GET`/`PUT`/`DELETE /drafts/{draftId}`, `POST /drafts/{draftId}/submission`, `GET /gap-requests` and `POST /gap-requests/{gapRequestId}/acceptance` and `/dismissal`.
- C1 behaviour: `winningVersionId` must equal the item's current version (BR3.2); the proposal ETag is `id:status:revision:approvals` (BR2.9); `GET /proposals/{proposalId}` returns the parties and who still has to approve (`requiredApprovers`), the approvals, the weight and the assessment; `Proposal.origin` values in the contract (web, extraction, agent, conversation, tool) are stored as person, extraction, ai-agent, person and ai-agent, and the API keeps returning the contract's values; `kind` reassess and origin system are returned for the re-assess request.
- C7 (U3, additive): `approversFor` also returns who can satisfy each owner entry (parties); `applyApprovedChange` takes the list of approvals for the history and an optional confirmed-replaces version (BR3.2); an item version may have an empty owner list for a create (BR1.5); U3's user-deactivated handler calls U6's reroute in the same transaction (BR6.1).
- C3 job `proposal.reassess` (named in the contract summary by U5) is published and handled here (BR4.2).
- U6 adds the tables `approval_parties`, `approvals`, `change_requests`, `supports`, `reassessment_links`, `drafts`, `gap_requests` and `support_settings`; widens the `proposals` status (changes-requested, withdrawn), kind (reassess), origin (extraction, system) and proposer kind (system) checks and adds `revision`, `assessment`, `assessment_revision` and `updated_at`; widens the `decisions` outcome check (withdrawn) and adds `capacity`, `is_override` and the override fields. Each table carries the organisation and row-level security.

## Workflows

### W1 Raise a proposal (AC2.1.1 to AC2.2.3, AC2.11.x)

1. Check the role (BR1.1). Take the organisation from the request.
2. Validate the shape and fields; name each problem and keep the text (BR1.2, BR1.3).
3. Store the proposal open with its origin, revision 1 and the idempotency key (BR1.4).
4. Assess it and store the result (BR4.1); an unavailable result schedules `proposal.reassess` (BR4.2).
5. Show it to its required approvers (BR5.1).

### W2 Decide (AC2.4.x to AC2.8.x)

1. Lock each affected item in id order, then the proposal (BR2.9). Check the ETag.
2. Check the caller may decide (BR2.1). An Admin who is not a required owner needs a reason (BR2.5).
3. Reject: reason required (BR2.6); the proposal becomes rejected.
4. Request changes: reason required; status changes-requested (BR2.7).
5. Approve: if out of date, require the winning version first (BR3.2). Store the approval with the self-approval flag (BR2.4). If every party has now been satisfied, apply the change through U3, write the decision, mark other proposals on the item out of date (BR3.1); otherwise leave it open, waiting on the remaining parties (BR2.2).

### W3 Resubmit, withdraw (AC2.13.x)

1. Resubmit: only the proposer, only from changes-requested; replace the changes, raise the revision, clear approvals, re-assess (BR2.7).
2. Withdraw: only the proposer, only while undecided (BR2.8).

### W4 Leaving owner (AC5.5.x)

1. U3's existing user-deactivated handler removes the person from the items they own and notifies Approvers about items left unowned.
2. In the same transaction it calls U6, which works the parties out again for each waiting proposal on those items (BR6.1); no second consumer and no second notice.
3. An Approver takes ownership with an ordinary change proposal (BR6.2).

### W5 Gap request (AC4.4.x)

1. The assistant offers; only an accept calls `POST /gap-requests` (BR7.1).
2. Route to the nearest context's owners or to Approvers and Admins (BR7.2).
3. An approver accepts (opens a prefilled draft) or dismisses with a reason.

### W6 Support and re-assess (FR3.7, FR3.8)

1. A member supports once with an optional comment (BR8.1).
2. If the proposal was held back or rejected by a context's rule and the supporter count reaches the threshold, raise one re-assess proposal to that context's owners (BR8.3, BR8.4, BR8.5).

## State: Proposal

| From | To | Trigger | Rule |
|---|---|---|---|
| (none) | open | submitted | BR1.4 |
| open | approved | last required owner approves | BR2.2 |
| open | rejected | any approver rejects | BR2.2, BR2.6 |
| open | changes-requested | an approver requests changes | BR2.7 |
| changes-requested | open | proposer resubmits (revision + 1) | BR2.7 |
| open, changes-requested | out-of-date | another proposal on the item is approved | BR3.1 |
| open, changes-requested, out-of-date | withdrawn | proposer withdraws | BR2.8 |
| out-of-date | approved | approver confirms it replaces the current version and approves | BR3.2 |
| out-of-date | open | proposer rebases it (revision + 1) | BR3.1, BR2.7 |
| rejected | rejected | support only, feeding the re-assess loop | BR8.1 |
| approved, rejected, withdrawn | (final) | none | BR2.10 |

## Entity relationships (derived from entities.md)

```mermaid
erDiagram
    ORGANISATION ||--o{ PROPOSAL : owns
    ITEM ||--o{ PROPOSAL : "is changed by"
    PROPOSAL ||--o{ APPROVALPARTY : needs
    PROPOSAL ||--o{ APPROVAL : has
    PROPOSAL ||--o| DECISION : "ends with"
    PROPOSAL ||--o{ CHANGEREQUEST : receives
    PROPOSAL ||--o{ SUPPORT : gathers
    PROPOSAL ||--o| REASSESSMENTLINK : triggers
    USER ||--o{ DRAFT : keeps
    ORGANISATION ||--o{ GAPREQUEST : receives
    ORGANISATION ||--o| SUPPORTSETTINGS : sets
```

Text fallback: an organisation owns proposals; an item is changed by many proposals; a proposal has approvals, at most one decision, change requests, supports and at most one re-assess link; a user keeps drafts; an organisation receives gap requests and has one support setting.

## Rules summary (derived from rules.md)

| Group | Rules | What they decide |
|---|---|---|
| Raising | BR1.1 to BR1.7 | Contributor and above; reason and fields; nothing live until approved; unowned; archive and links; private drafts |
| Routing and deciding | BR2.1 to BR2.11 | Approvers; all parties; self-approval flag; override; reasons; request changes; withdraw; one decision; final; Admin withdraws for a departed proposer |
| Out of date | BR3.1 to BR3.2 | Marking; the approver names the winner |
| Assessment | BR4.1 to BR4.2 | Stored per revision; unavailable shown and retried |
| Inbox | BR5.1 | "Mine"; origin |
| Leaving owners | BR6.1 to BR6.2 | Reroute to Approvers; take ownership |
| Gap requests | BR7.1 to BR7.2 | Accept to raise; routing |
| Supporters | BR8.1 to BR8.5 | Support, weight, re-assess loop, threshold |
| Waiting | BR9.1 | No expiry |

## Sources

- [Q1] What "Request changes" does: keep alive, edit and resubmit, approvals cleared.
- [Q2] Admin override with several owners: one override decides all.
- [Q3] Supporters and the re-assess loop: build all, default threshold, Admin setting.
- [Q4] Who gets a gap request: nearest context's owners, else Approvers and Admins.
- [Q5] Proposals nobody decides: stay open, show waiting time.
- [desc] Unit U6: drafts and proposals, approval routing, request changes and withdraw, out-of-date, archive and link proposals, gap requests, rerouting, applying approved changes.

## Assumptions & Open Questions

- [assumption] The draft routes and the `PUT /proposals/{proposalId}` resubmission are design choices to carry "drafts" and Q1; no story names the draft routes, and U19 may change their shape without changing the rules.
- [assumption] `extraction` joins the origin values because FR3.2 names it and U8 will raise those proposals; today's code stores only person and ai-agent.
- [assumption] "Held back" and "rejected by a context rule" (BR8.3) are defined in rules.md from U3's governing context and the decider's recorded capacity; the re-assess request is a proposal of kind reassess raised by the system, a design choice the questions did not settle.
- [assumption] Approvals by an owner who is later deactivated stay valid (BR6.1); no story says otherwise.
- [assumption] "Every owner must approve" (unit definition) is read as one approval per owner entry, with a group counting once; the questions did not ask about groups.
- [assumption] Allowing an empty owner list on a created version (BR1.5) changes a U3 database check and writer rule; U3 is already built, so this is a change to its files made in this Unit's code step.
