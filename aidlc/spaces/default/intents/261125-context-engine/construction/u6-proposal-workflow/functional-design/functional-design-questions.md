# Functional Design Questions: u6-proposal-workflow

Unit U6 is the heart of the approval flow: drafts and proposals, who must approve, request changes and withdraw, out-of-date proposals, one decision only, archive and link proposals, gap requests, rerouting when a person leaves, and applying approved changes (US2.1 to US2.9, US2.11 to US2.14, US4.4, US5.5; FR1.4, FR2.1, FR2.3, FR3.1 to FR3.8).

**What is already settled (not asked again):**
- Today's code (U1 and U3) already raises a proposal with a reason, lets one approver approve or reject it in one transaction, marks siblings out of date, and applies the change through U3. U6 extends that path; it does not replace it.
- Owners approve whatever their role; for an unowned item an Approver or Admin approves; every owner must approve and any rejection rejects (unit definition, FR3.3).
- Approving your own proposal is allowed and flagged "self-approved" (US2.6). An Admin can approve or reject in place of an owner only with a reason, the history marks it "Admin override", and the owner is notified (US2.7).
- A decision sends the proposal's ETag; a second decision gets "already decided"; a proposal whose item changed is "out of date" and the approver names which version wins (US2.8, C1).
- Withdraw is only for the proposer's own undecided proposal (US2.13). Archiving is the only removal; there is no delete (US2.12).
- The impact assessment comes from U5. U6 stores it with the proposal and re-runs it through the `proposal.reassess` job when it was unavailable (C3, C7).

---

## Q1. [Product owner] What "Request changes" does
The approver can Approve, Request changes or Reject (FR3.4). Rejecting ends the proposal. What should "Request changes" do?

A) The proposal stays alive, marked "changes requested", with the approver's reason. The proposer edits the same proposal and sends it back; the new version replaces the old, and any approvals already given are cleared so owners look again (Recommended)
B) It closes the proposal like a rejection, with the reason kept, and the proposer raises a new proposal if they want to try again
X) Other (please specify)

[Answer]: A

## Q2. [Product owner] Admin override with several owners
When an item has several owners, every one must approve. If an Admin overrides, what does it count for?

A) One override decides the whole proposal: it stands in for all owners who have not yet approved, and the history shows who was overridden (Recommended)
B) An override stands in for one owner only; the Admin must override once per remaining owner
X) Other (please specify)

[Answer]: A

## Q3. [Product owner] Supporters and the "re-assess the context" loop
Requirements FR3.7 and FR3.8 (added during U3's design) say any member can support a proposal once, a proposal shows its weight, and a proposal held back by a higher-level context's rule that gets enough supporters raises a re-assess proposal to that context's owners. They are noted as U6's but are not in the unit's list or in any story. Build them in this Unit?

A) Yes: build supporters, weight and the re-assess loop here, with the default threshold (5 supporters or 10% of active people, whichever is smaller) and an Admin setting for it (Recommended, they are written requirements)
B) Build supporters and weight now, and leave the re-assess loop for a later release
C) Leave both out of this Unit; no story needs them yet
X) Other (please specify)

[Answer]: A

## Q4. [Product owner] Who gets a gap request
When the assistant finds nothing that matches and offers to raise a gap (FR8.2, US4.4), who should receive it?

A) The owners of the nearest context the question was asked in; if there is none or it is unowned, any Approver or Admin sees it in their inbox. It is a normal inbox entry that can be accepted, which opens a draft, or dismissed with a reason (Recommended)
B) Always the Admins, who hand it on to someone
X) Other (please specify)

[Answer]: A

## Q5. [Product owner] Proposals that nobody decides
A proposal can wait a long time. What should happen to an open proposal nobody has decided?

A) Nothing automatic: it stays open until decided or withdrawn, and shows how long it has waited. The owner's reminders (U7) cover the nudging (Recommended)
B) It closes itself after a set time (for example 30 days) with the history noting "expired"
X) Other (please specify)

[Answer]: A
