# Functional Specification — U3 knowledge graph

The behaviour of the knowledge graph: the workflows other units drive through it and the lifecycle of items. This file is the source of truth for workflows and state machines; data shapes are in `entities.md`, decision logic in `rules.md`.

**Stories this Unit implements** (`inception/user-stories/stories.md`, mapped in `inception/units-generation/unit-of-work-story-map.md`): US2.12, US2.14, US3.3 (data), US3.5, US3.7, US5.1, US5.5 (unowning). Screens are U18's and U19's; proposals and decisions are U6's; reminders U7's.

**Answers** (`functional-design-questions.md`, summary confirmed): organisation types change by Admin-approved proposal (Q1); departed owners are dropped and items can become unowned (Q2); contexts carry approval rules and the highest-level rule wins (Q3, Q4); temporary contexts (Q4); proposal weight and the context review loop (feedback, Q5, Q6), built by U6 with U3 naming the governing context.

## Interfaces U3 provides inside `api` (contract C7)

| Interface and operation | Input | Result | Rules |
|---|---|---|---|
| KnowledgeGraphWriter.applyApprovedChange | proposalId, changes, approvedBy | new version ids; one transaction; refuses if a base version moved | BR2.1, BR3.3, BR4.1, BR1.1 to BR1.4, BR3.1 to BR3.4, BR5.1, BR6.1, BR6.2, BR8.5 |
| KnowledgeGraphWriter.currentVersions | itemIds | current version ids | BR2.1 |
| KnowledgeGraphWriter.owners (changed additively) | itemIds | each item's current owners list, or unowned (C7 said "ownerId or null"; owners are a list since U1) | BR5.0, BR5.3 |
| KnowledgeGraphWriter.approversFor (added) | either an itemId, or for a create proposal the proposed owners and proposed context id | approver user ids, the rule used, and the governing context id or none | BR6.3, BR6.4, BR6.5 |
| KnowledgeGraphWriter.recordConfirmation (added) | itemId, userId | the confirmation; resets the review date (U7 checks who may confirm) | BR2.5 |
| KnowledgeGraphReader.getItems | itemIds, atVersion or atTime (atTime added) | items | BR8.1, BR8.4 |
| KnowledgeGraphReader.neighbours | itemIds, depth 1 or 2, includeArchived (added, default false) | links and item ids | BR8.3 |
| KnowledgeGraphReader.search | query, filters, role | approved, unarchived results | BR8.2 |
| KnowledgeGraphReader.staleItems | asOf | stale items | BR7.2 |
| KnowledgeGraphReader.typeDefinitions (added) | none | active item and link types | BR1.1, BR3.1 |
| KnowledgeGraphReader.temporaryContexts (added) | asOf | contexts past their end date or with a condition, for the scheduled check (U4, U7) | BR6.6 |

`approversFor`, `recordConfirmation`, `typeDefinitions`, `temporaryContexts`, the list-valued `owners` result, `getItems` with `atTime` and `neighbours` with `includeArchived` are additive changes owned by U3 (contract ownership rules); they are recorded under C7 in `inception/contract-design/contract-summary.md`.

## Workflows

### W1 Apply an approved change (US2.12, US2.14, US5.1)

1. U6 calls `applyApprovedChange` after a decision.
2. In one transaction: check each change's base version is still current (else refuse, BR2.1); check type, fields, owners, links and applies-to (BR1, BR3, BR5.1, BR6.1, BR6.2, BR8.5).
3. Write the new version (the next number), move the item's current version, add or close links (both ends), set `lastReviewedAt` (BR7.2).
4. An archive change sets status archived (BR4.1); links to it stay and show as archived (BR4.2).

### W2 Read an item (US3.5)

1. Check the reader's role through U2's Access.
2. Return the current version, links (archived ends marked), owners or "unowned", applies-to, review period, last review date, stale or not, and sources; a source the reader may not see says "restricted" (BR8.1).

### W3 History (US3.7)

1. List versions newest first, with system ownership changes and "still correct" confirmations among them, each with who, when and why (BR2.3, BR2.5).
2. On request, compare a version with the one before: each field and link labelled added, removed or changed in words.

### W4 Departed owner (US5.5)

1. The `user.deactivated` job arrives (from U2).
2. For each item whose current owners list the person: record an ownership change removing them (BR5.2). Current owners are the current version's owners minus later ownership changes, and the next version starts from them, so the person is never copied back (BR5.0).
3. For each group the person was in that now has no active member, check the items that group owns.
4. Any item with no active person or group owner left is unowned; U2's approvers are notified once (BR5.3).
5. Running the job twice changes nothing more. An Approver later re-owns the item through a proposal (BR5.4).

### W4b "Still correct" confirmation (US5.4, through U7)

1. U7 checks the person may confirm, then calls `recordConfirmation`.
2. In one transaction: a ReviewConfirmation is added and the item's review date is reset; no new version is made (BR2.5).

### W5 Who may approve (U6 asks; FR1.5, FR3.8)

1. Walk the "in context" chain upwards from the item, or for a create proposal from the proposed context, passing through archived contexts without counting their rules (BR6.3).
2. The highest context with a rule gives the rule and is the governing context (BR6.3).
3. Work out the approvers from the rule: a governing context's rule uses that context's owners; the default rule uses the nearest unarchived context's owners. The item's owners are its current owners, or the proposed owners for a create. Groups are expanded, agents excluded; none left means unowned and U2's approvers decide (BR6.4).
4. Return the approvers, the rule and the governing context (BR6.5). U6 uses the governing context to raise the context review when a held-back proposal reaches its support threshold (FR3.8).

Example: "Discounts above 20% need finance sign-off" (owner Priya) is in "Sales team rules" (owner Maria), inside "Cut costs" (rule: item owners only). The approvers are Priya; the governing context is "Cut costs". When "Cut costs" is archived, there is no rule above, so Priya or Maria may approve.

### W6 Organisation types (FR1.1)

1. An Admin-approved type proposal is applied: a new `ItemType` or `LinkType` version (BR1.3).
2. Items created or changed afterwards are checked against the new version; existing versions are not re-checked (BR1.2).

### W7 Search, neighbours and the replay (US3.3, U5, U14)

1. Search: current versions of approved, unarchived items the reader may see (BR8.2).
2. Neighbours: depth 1 or 2, both directions (BR8.3).
3. Graph at a time: items and links as they stood, ordered by approval time (BR8.4).

## State machines

```mermaid
stateDiagram-v2
    state "Item" as I {
        [*] --> active: create proposal approved
        active --> active: change proposal approved (new version)
        active --> archived: archive proposal approved
    }
    state "Ownership (derived)" as O {
        [*] --> owned
        owned --> unowned: last active owner deactivated
        unowned --> owned: proposal sets new owners
    }
    state "Type" as T {
        [*] --> t_active: type proposal approved
        t_active --> t_active: change approved (new type version)
        t_active --> retired: retire approved
    }
```

<!-- Text fallback: An item is active from its approved create proposal, gets a new version on each approved change, and becomes archived by an approved archive proposal; nothing returns from archived. Ownership is derived: owned until the last active owner is deactivated, then unowned until a proposal sets new owners. A type is active from its approved proposal, gets new versions on approved changes, and can be retired but never deleted. -->

| Entity | From | To | Trigger | Rule |
|---|---|---|---|---|
| Item | active | archived | archive proposal approved | BR4.1 |
| Item (derived) | owned | unowned | last active owner deactivated | BR5.2, BR5.3 |
| Item (derived) | unowned | owned | proposal sets owners | BR5.4 |
| ItemType, LinkType | active | retired | Admin-approved proposal | BR1.3 |

## Entity relationships (derived from `entities.md`)

```mermaid
erDiagram
    Item ||--o{ ItemVersion : has
    Item ||--o{ OwnershipChange : has
    Item ||--o{ ReviewConfirmation : has
    Item ||--o{ Link : "from"
    Item ||--o{ Link : "to"
    ItemType ||--o{ Item : types
    LinkType ||--o{ Link : types
```

<!-- Text fallback: An item has many versions, many system ownership changes and many "still correct" confirmations, and is the from-end or to-end of many links. Each item has one item type; each link has one link type. -->

## Rules summary (derived from `rules.md`)

| Area | Rules |
|---|---|
| Items and types | BR1.1 to BR1.4 |
| History | BR2.1 to BR2.5 |
| Links | BR3.1 to BR3.4 |
| Archiving | BR4.1 to BR4.3 |
| Ownership | BR5.0 to BR5.4 |
| Contexts and approval rules | BR6.1 to BR6.6 |
| Freshness data | BR7.1, BR7.2 |
| Reading, search, traversal | BR8.1 to BR8.5 |

## Left to other units

- Proposal support, weight and the context review loop (FR3.7, FR3.8): U6; shown by U19.
- The scheduled temporary-context check (FR1.6): U4 (AI assessment) and U7 (scheduling), raising the archive proposal through U6.
- Rerouting waiting proposals on deactivation (AC5.5.2): U6. Replay animation and reduced motion (AC3.3.2): U18.
