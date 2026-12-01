## Review

**Verdict:** READY
**Reviewer:** aidlc-architecture-reviewer-agent
**Date:** 2026-11-30T15:23:07Z
**Iteration:** 2
**Verdict Dictated:** no

### Findings

| ID | Severity | Location | Finding | Required action | Status |
|---|---|---|---|---|---|
| R-01 | Major | aidlc/spaces/default/intents/261125-context-engine/construction/u3-knowledge-graph/functional-design/rules.md > BR5.2, BR2.1; entities.md > ItemVersion.owners, OwnershipChange; functional-spec.md > W1, W4 | Owners live in an immutable ItemVersion, and a departed owner is removed by an OwnershipChange row that creates no version. Nothing says how the current owners are computed from the two. W1 writes a new version as a snapshot, so a later approved change to an unrelated field (or one racing the deactivation job, since an OwnershipChange does not move the base version) can copy the deactivated person back into the owners list. The design also never says whether the removal outlives a later version that deliberately re-lists the person. Separately, BR5.3 counts a group with no active member as unowned, but the unowned notification fires only for items that list the person directly, so an item whose only owner is a group that just lost its last member becomes unowned silently. | Define effective owners (the current version's owners minus removals recorded after that version was approved, or an equivalent rule). State that a new version's owners drop already-removed people, and how the deactivation job and applyApprovedChange are serialised. Extend W4 and BR5.3 to notify when a group becomes empty. | Resolved (reviewer) |
| R-02 | Major | aidlc/spaces/default/intents/261125-context-engine/construction/u3-knowledge-graph/functional-design/rules.md > BR1.1, BR1.3 (retire), BR4.1; functional-spec.md > state machine Type | BR1.1 refuses any proposal that creates or changes an item whose type is not active. BR1.3 lets a type in use be retired. After retirement every existing item of that type cannot be changed, re-owned, re-linked or archived. That includes an unowned item whose type was retired, which BR5.4 needs to re-own, and the archive that BR4.1 relies on. | Apply the active-type check to create proposals only. Define changes and archives of items with a retired type (allowed against the type version they were created under, or with a defined migration). Update BR1.1 and BR5.4 to match. | Resolved (reviewer) |
| R-03 | Major | aidlc/spaces/default/intents/261125-context-engine/construction/u3-knowledge-graph/functional-design/functional-spec.md > interface table `approversFor`, W5; rules.md > BR6.3, BR6.4 | `approversFor` takes an existing `itemId`. For a create proposal there is no Item row, no owners and no "in context" link yet (U1 reserves the id only; U1 BR on create has the proposed version's owners decide). A new item proposed into a governed context (for example "Cut costs" with "context owners only") therefore has no defined approver set, so the highest-level-wins rule cannot be applied to creation, which is where the Q3 and Q4 answers matter most. | Give `approversFor` a form for a not-yet-existing item (proposed owners and proposed context from the proposal). State which context chain and rule govern a create, and who approves a new context. | Resolved (reviewer) |
| R-04 | Major | aidlc/spaces/default/intents/261125-context-engine/construction/u3-knowledge-graph/functional-design/rules.md > BR7.2, BR2.3; functional-spec.md > interface table, W3; inception/requirements-analysis/requirements.md > FR10.4 | FR10.4 requires that re-confirming an item without changing it resets the review date and is recorded in history. BR7.2 says a U7 "still correct" confirmation sets `lastReviewedAt`, but U3 offers no operation to record one. `Item` is the only place the date lives, and BR2.3 and W3 list only versions and ownership changes, so a confirmation is not in history. The contract's `confirmItem` endpoint has no U3 write behind it. | Add a U3 operation and an immutable record (or version flag) for confirmations. State that it sets `lastReviewedAt` and `lastReviewedBy`, and show it in W3 and BR2.3. Also say whether BR2.2 covers it. | Resolved (reviewer) |
| R-05 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u3-knowledge-graph/functional-design/entities.md > LinkType; rules.md > BR1.3, BR3.1 | BR1.3 and W6 say each organisation link type change is a new, unchangeable version. `LinkType` has no `version`, `approvedBy` or `approvedAt`, and `Link` records no link type version. | Give `LinkType` the same versioning and approval attributes as `ItemType`, or drop the versioning claim for link types. | Resolved (reviewer) |
| R-06 | Minor | aidlc/spaces/default/intents/261125-context-engine/inception/contract-design/contract-summary.md > C7 KnowledgeGraphWriter.owners, KnowledgeGraphReader.getItems/search; functional-spec.md > interface table | The C7 contract still says `owners` returns "ownerId or null" (a single owner), `getItems` takes `atVersion?` only, and only three operations are recorded as additive. The U3 spec changes the shape of `owners` (list, or unowned), adds `atTime` to `getItems` and an archived-ends option to `neighbours`, and U6 compiles against C7. | Update the C7 entries for `owners`, `getItems` and `neighbours` to match, or state that the spec's shapes supersede them. | Resolved (reviewer) |
| R-07 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u3-knowledge-graph/functional-design/rules.md > BR3.4, BR6.3; functional-spec.md > W1 | The no-loop and one-live-context checks run inside the apply transaction, but the base-version check guards only the item being changed. Two approved proposals (A in B, and B in A) can each pass and together create a loop. The chain walk in BR6.3 then has no stated stop. The walk also says "skipping" archived contexts without saying whether it continues above one. | State the locking or constraint that keeps the invariant under concurrency. Give the walk a depth or visited-set guard, and say whether the walk continues above an archived context. | Resolved (reviewer) |
| R-08 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u3-knowledge-graph/functional-design/rules.md > BR6.4; entities.md > Link; BR3.1 | For "item owners or context owners" the approvers use the nearest context's owners, even when the rule came from a higher governing context. Also, U1's `Link.linkType` includes `applies-to`, but BR3.1's built-in list drops it, with no migration of existing links. | Confirm the nearest-context choice or use the governing context's owners. State how existing `applies-to` links are mapped or kept. | Resolved (reviewer) |
| R-09 | Minor | aidlc/spaces/default/intents/261125-context-engine/construction/u3-knowledge-graph/functional-design/rules.md > BR1.2 vs BR1.1 | BR1.2 says fields are checked against the type version current at proposal time, while BR1.1 says an item of a retired type is checked against the version it was last saved with. The two can disagree after a type change. | State in BR1.2 that for a changed item the current version of an active type applies, and for a retired type the last-saved version applies. | New |

> R-01 Reviewer note: BR5.0 defines current owners (version owners minus later ownership changes), drops deactivated owners when a new version is applied, and states item-row locking between apply and the deactivation job. BR5.2/BR5.3 notify approvers once when an owning group loses its last active member.

> R-02 Reviewer note: BR1.1 limits the active-type check to create proposals and states that items of retired types can still be changed, re-owned, linked and archived, checked against their last-saved type version. BR1.3 matches.

> R-03 Reviewer note: approversFor has a create form (proposed owners and context); BR6.3, BR6.4 and W5 walk from the proposed context and use the proposed owners.

> R-04 Reviewer note: recordConfirmation, the ReviewConfirmation entity, BR2.5, W4b and W3/BR2.3 now cover "still correct" confirmations, with lastReviewedAt and lastReviewedBy set.

> R-05 Reviewer note: LinkType now carries version, status, proposalId, approvedBy and approvedAt.

> R-06 Reviewer note: contract-summary.md line 605 records approversFor (with the create form), recordConfirmation, typeDefinitions, temporaryContexts, list-valued owners, getItems atTime and neighbours includeArchived.

> R-07 Reviewer note: BR3.4 adds a per-organisation context lock; BR6.3 adds a 50-step error guard and says archived contexts are passed through.

> R-08 Reviewer note: BR6.4 distinguishes governing-context owners (explicit rule) from nearest-unarchived-context owners (default); BR3.1 keeps U1's applies-to as a retired built-in type and moves its meaning into content (BR8.5).

### Validation Tool Results

| Tool | Result | Interpretation |
|---|---|---|
| aidlc engine sensor-traceability | pass: true; gaps, orphans, missing_from_table, missing_from_upstream_ids, invalid_entries, invalid_targets all empty; findings_count 0 | Traceability is complete. |

### Summary

All eight prior findings are fixed in the artifacts and in the C7 entry of the contract summary. One minor wording inconsistency remains between BR1.1 and BR1.2, and it does not block a developer from building the unit.
