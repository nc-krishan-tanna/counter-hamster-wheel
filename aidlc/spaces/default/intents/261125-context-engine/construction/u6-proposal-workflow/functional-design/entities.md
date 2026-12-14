# Entities — U6 proposal workflow

The data U6 owns, from the unit definition in `unit-of-work.md`, the requirements in `requirements.md` (FR1.4, FR2.1, FR2.3, FR3.1 to FR3.8, FR8.2) and the ProposalWorkflow building block in `components.md`. Today's code (U1 and U3) already has `proposals` and `decisions`; U6 extends them and adds approvals, change requests, supporters, drafts and gap requests. Items, versions, links, owners and roles are U3's and U2's; the assessment shape is U5's. Answers are `Q<n>` in `functional-design-questions.md`.

```yaml
entities:
  - name: Proposal
    description: A request to change approved knowledge. Nothing is live until it is approved (FR3.1). Existing entity, extended.
    kind: entity (aggregate root)
    identifier: proposalId
    attributes:
      - { name: proposalId, type: uuid, required: true, unique: true }
      - { name: organisationId, type: uuid, required: true, references: Organisation }
      - { name: kind, type: enum, required: true, allowed: [create, change, add-link, remove-link, reassess], description: "An archive is a change whose status is archived (US2.12); reassess is the context re-assess request (BR8.3) and applies no version" }
      - { name: itemId, type: uuid, required: true, description: "The item changed; for a create, the id the item will have" }
      - { name: baseVersionId, type: uuid, required: false, description: "The approved version the change was written against; empty for a create (FR3.5)" }
      - { name: changes, type: json, required: true, description: "The proposed change, replaced on each resubmission (BR2.7)" }
      - { name: reason, type: text, required: true, min: 1 }
      - { name: origin, type: enum, required: true, allowed: [person, extraction, ai-agent, system], description: "extraction and system added by U6; today's code has person and ai-agent. The API's web and conversation are stored as person, tool as ai-agent, extraction as extraction (FR3.2)" }
      - { name: proposerKind, type: enum, required: true, allowed: [user, service-account, system] }
      - { name: proposerId, type: text, required: true }
      - { name: status, type: enum, required: true, allowed: [open, changes-requested, approved, rejected, withdrawn, out-of-date], default: open }
      - { name: revision, type: integer, required: true, default: 1, min: 1, description: "Goes up each time the proposer resubmits after a change request (Q1)" }
      - { name: assessment, type: Assessment, required: false, description: "U5's latest result for this revision, stored as returned, including the unavailable result (BR4.1)" }
      - { name: assessmentRevision, type: integer, required: false, description: "The revision the stored assessment was made for" }
      - { name: createdAt, type: timestamp, required: true }
      - { name: updatedAt, type: timestamp, required: true }
      - { name: idempotencyKey, type: text, required: true, max: 200 }
      - { name: requestHash, type: text, required: true }
    constraints:
      - "Unique per (organisation, proposer, idempotency key); the same key with the same hash returns the first proposal"
      - "A decided proposal (approved, rejected, withdrawn) never changes again (BR2.10)"
    relationships:
      - { to: Item, cardinality: "many to 1", direction: "Proposal -> Item" }
      - { to: Approval, cardinality: "1 to 0..n", direction: "Proposal -> Approval" }
      - { to: Decision, cardinality: "1 to 0..1", direction: "Proposal -> Decision" }
      - { to: ChangeRequest, cardinality: "1 to 0..n", direction: "Proposal -> ChangeRequest" }
      - { to: Support, cardinality: "1 to 0..n", direction: "Proposal -> Support" }

  - name: Approval
    description: One owner's approval of one revision of a proposal. Every required owner must have one before the change is applied (BR2.2). New.
    kind: entity
    identifier: approvalId
    attributes:
      - { name: approvalId, type: uuid, required: true, unique: true }
      - { name: proposalId, type: uuid, required: true, references: Proposal }
      - { name: revision, type: integer, required: true }
      - { name: approverId, type: text, required: true, references: User }
      - { name: onBehalfOf, type: list<text>, required: false, description: "Owners an Admin override stood in for (BR2.5, Q2)" }
      - { name: isSelfApproval, type: boolean, required: true, default: false }
      - { name: isOverride, type: boolean, required: true, default: false }
      - { name: overrideReason, type: text, required: false, description: "Required when isOverride" }
      - { name: comment, type: text, required: false }
      - { name: approvedAt, type: timestamp, required: true }
    constraints:
      - "One approval per approver per proposal revision"
      - "Approvals of an earlier revision no longer count after a resubmission (BR2.7)"

  - name: Decision
    description: The final outcome of a proposal, with who decided and why. Existing entity, one per proposal, extended with override and withdrawal.
    kind: entity
    identifier: decisionId
    attributes:
      - { name: decisionId, type: uuid, required: true, unique: true }
      - { name: proposalId, type: uuid, required: true, unique: true, references: Proposal }
      - { name: deciderId, type: text, required: true }
      - { name: outcome, type: enum, required: true, allowed: [approved, rejected, withdrawn] }
      - { name: capacity, type: enum, required: false, allowed: [owner, context-owner, approver, admin], description: "In what capacity the decider acted; 'context-owner' marks a rejection by a governing context's owner (BR8.3)" }
      - { name: comment, type: text, required: false, description: "Required for a rejection and for an override" }
      - { name: isSelfApproval, type: boolean, required: true, default: false }
      - { name: isOverride, type: boolean, required: true, default: false }
      - { name: decidedAt, type: timestamp, required: true }

  - name: ApprovalParty
    description: One owner entry (a person, a group counted once, or the Approver and Admin pool for an item with no people) that must approve a revision of a proposal. Worked out at submission and resubmission and again when an owner leaves (BR2.2, BR6.1). New.
    kind: entity
    identifier: partyId
    attributes:
      - { name: partyId, type: uuid, required: true, unique: true }
      - { name: proposalId, type: uuid, required: true, references: Proposal }
      - { name: revision, type: integer, required: true }
      - { name: itemId, type: uuid, required: true, description: "The affected item this party belongs to; a link proposal has parties for both ends" }
      - { name: ownerKind, type: enum, required: true, allowed: [user, group, pool] }
      - { name: ownerRef, type: text, required: false, description: "User or group id; empty for the pool" }
      - { name: satisfiedByApprovalId, type: uuid, required: false, references: Approval }
    constraints:
      - "One row per (proposal, revision, item, owner)"
      - "The change is applied when every party of the current revision has satisfiedByApprovalId"

  - name: ChangeRequest
    description: An approver's request that the proposer change the proposal, with the reason. Kept in the history (FR2.3, Q1). New.
    kind: entity
    identifier: changeRequestId
    attributes:
      - { name: changeRequestId, type: uuid, required: true, unique: true }
      - { name: proposalId, type: uuid, required: true, references: Proposal }
      - { name: revision, type: integer, required: true, description: "The revision the approver looked at" }
      - { name: requestedBy, type: text, required: true, references: User }
      - { name: reason, type: text, required: true, min: 1 }
      - { name: requestedAt, type: timestamp, required: true }

  - name: Support
    description: One member's support for a proposal, with an optional comment. Informs the decider and never approves (FR3.7, Q3). New.
    kind: entity
    identifier: supportId
    attributes:
      - { name: supportId, type: uuid, required: true, unique: true }
      - { name: proposalId, type: uuid, required: true, references: Proposal }
      - { name: userId, type: text, required: true, references: User }
      - { name: roleAtSupport, type: enum, required: true, allowed: [reader, contributor, approver, admin], description: "Kept so weight does not change if the role does" }
      - { name: teamId, type: uuid, required: false }
      - { name: comment, type: text, required: false }
      - { name: supportedAt, type: timestamp, required: true }
    constraints:
      - "One support per person per proposal"

  - name: ReassessmentLink
    description: Records that a context re-assess proposal was raised because a proposal reached the support threshold (FR3.8, Q3). New.
    kind: entity
    identifier: reassessmentId
    attributes:
      - { name: reassessmentId, type: uuid, required: true, unique: true }
      - { name: originalProposalId, type: uuid, required: true, references: Proposal }
      - { name: contextItemId, type: uuid, required: true }
      - { name: reassessProposalId, type: uuid, required: true, references: Proposal }
      - { name: createdAt, type: timestamp, required: true }
    constraints:
      - "Unique on originalProposalId, so at most one per original proposal (BR8.5)"

  - name: Draft
    description: A person's saved, unsubmitted proposal. Private to its creator; submitting turns it into a proposal. New.
    kind: entity
    identifier: draftId
    attributes:
      - { name: draftId, type: uuid, required: true, unique: true }
      - { name: organisationId, type: uuid, required: true, references: Organisation }
      - { name: userId, type: text, required: true, references: User }
      - { name: kind, type: enum, required: true, allowed: [create, change, add-link, remove-link] }
      - { name: itemId, type: uuid, required: false }
      - { name: changes, type: json, required: true }
      - { name: reason, type: text, required: false }
      - { name: createdAt, type: timestamp, required: true }
      - { name: updatedAt, type: timestamp, required: true }

  - name: GapRequest
    description: A request, raised when nothing approved matches a question, for an owner to fill the gap (FR8.2, Q4). New.
    kind: entity
    identifier: gapRequestId
    attributes:
      - { name: gapRequestId, type: uuid, required: true, unique: true }
      - { name: organisationId, type: uuid, required: true, references: Organisation }
      - { name: raisedBy, type: text, required: true }
      - { name: question, type: text, required: true, max: 2000 }
      - { name: nearestContextId, type: uuid, required: false }
      - { name: status, type: enum, required: true, allowed: [open, accepted, dismissed], default: open }
      - { name: draftId, type: uuid, required: false, description: "Set when accepted: the draft that was opened" }
      - { name: dismissReason, type: text, required: false }
      - { name: idempotencyKey, type: text, required: true, max: 200 }
      - { name: createdAt, type: timestamp, required: true }

  - name: SupportSettings
    description: The organisation's threshold for the re-assess loop (BR8.4). One row per organisation. New.
    kind: entity
    identifier: organisationId
    attributes:
      - { name: organisationId, type: uuid, required: true, unique: true, references: Organisation }
      - { name: supporterCount, type: integer, required: true, default: 5, min: 1 }
      - { name: activePeoplePercent, type: integer, required: true, default: 10, min: 1, max: 100 }
      - { name: updatedBy, type: text, required: false }
      - { name: updatedAt, type: timestamp, required: false }
```

The set is small: the existing proposal and decision, the per-owner approval, the change request and the supporters; plus drafts, gap requests and the threshold setting. Items, versions and links stay in U3; U6 reaches them only through U3's reader and writer.
