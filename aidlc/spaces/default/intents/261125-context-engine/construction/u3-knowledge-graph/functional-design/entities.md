# Entities — U3 knowledge graph

U3 owns the KnowledgeGraph building block (`inception/domain-design/components.md`) and completes the `Item`, `ItemVersion` and `Link` entities U1 created (`../../u1-walking-skeleton/functional-design/entities.md`), following `inception/requirements-analysis/requirements.md` (FR1, FR2, FR9.3, FR10, and FR1.5, FR1.6 added from this stage) and `inception/units-generation/unit-of-work.md` (U3). Rules are in `rules.md`; answers are `Q<n>` in `functional-design-questions.md`.

Every entity carries `organisationId` and is kept apart by row-level security, as in U1 and U2. `ItemType`, `LinkType`, `OwnershipChange` and `ReviewConfirmation` have no line in the component catalogue and come from this design: `ItemType` and `LinkType` from Q1 (organisations add types by proposal), `OwnershipChange` from Q2 (the system removes a departed owner without a proposal, and history must still show it), `ReviewConfirmation` from FR10.4 (a confirmation is recorded in history without a new version). An item's current owners are worked out from its current version and later ownership changes (BR5.0).

```yaml
entities:
  - name: Item
    description: A piece of knowledge. Its content lives in versions; the item points at its current approved version.
    attributes:
      - { name: itemId, type: identifier, required: true, unique: true }
      - { name: typeKey, type: text, required: true, references: ItemType, constraints: "never changes after creation (BR1.1)" }
      - { name: currentVersionId, type: identifier, required: true, references: ItemVersion }
      - { name: status, type: enum, required: true, allowed: [active, archived], default: active }
      - { name: lastReviewedAt, type: timestamp, required: true, constraints: "set on each approval and confirmation (BR7.2)" }
      - { name: lastReviewedBy, type: identifier, required: true, references: "User or system" }
    relationships:
      - { to: ItemVersion, cardinality: one-to-many, direction: Item has versions }
      - { to: Link, cardinality: one-to-many, direction: Item is either end of links }
      - { to: OwnershipChange, cardinality: one-to-many, direction: Item has system ownership changes }

  - name: ItemVersion
    description: An unchangeable snapshot of an item, made by one approved proposal (BR2.1).
    attributes:
      - { name: versionId, type: identifier, required: true, unique: true }
      - { name: itemId, type: identifier, required: true, references: Item }
      - { name: versionNumber, type: integer, required: true, min: 1, constraints: "unique per item, increments by 1" }
      - { name: typeVersion, type: integer, required: true, constraints: "the ItemType version its fields were checked against (BR1.2)" }
      - { name: title, type: text, required: true, min: 1, max: 200 }
      - { name: content, type: long-text, required: true, min: 1 }
      - { name: why, type: long-text, required: false }
      - { name: typeFields, type: structured, required: false, constraints: "values for the type's fields (BR1.2)" }
      - { name: owners, type: list<OwnerRef>, required: true, min: 1, constraints: "BR5.1" }
      - { name: appliesTo, type: structured, required: false, constraints: "include: people, groups or roles; except: people or groups (BR8.5)" }
      - { name: reviewPeriodDays, type: integer, required: true, min: 1, max: 3650, constraints: "default from organisation settings (BR7.1)" }
      - { name: status, type: enum, required: true, allowed: [active, archived] }
      - { name: approvalRule, type: enum, required: false, allowed: [item-owners-only, item-or-context-owners, context-owners-only], constraints: "context items only (BR6.2)" }
      - { name: validUntil, type: date, required: false, constraints: "context items only; temporary contexts (BR6.6)" }
      - { name: stillRelevantWhile, type: long-text, required: false, max: 2000, constraints: "context items only; plain-language condition (BR6.6)" }
      - { name: sources, type: list<Source>, required: true, min: 1 }
      - { name: proposalId, type: identifier, required: true, references: Proposal }
      - { name: proposedBy, type: identifier, required: true, references: "User or ServiceAccount" }
      - { name: reason, type: long-text, required: true }
      - { name: approvedBy, type: identifier, required: true, references: User }
      - { name: approvedAt, type: timestamp, required: true }
      - { name: flags, type: list<enum>, required: false, allowed: [self-approved, admin-override] }
    constraints:
      - "never updated or deleted after creation (BR2.2)"

  - name: Link
    description: A typed connection between two items, recorded with the versions that added and removed it.
    attributes:
      - { name: linkId, type: identifier, required: true, unique: true }
      - { name: fromItemId, type: identifier, required: true, references: Item }
      - { name: toItemId, type: identifier, required: true, references: Item }
      - { name: linkTypeKey, type: text, required: true, references: LinkType }
      - { name: addedInVersionId, type: identifier, required: true, references: ItemVersion }
      - { name: removedInVersionId, type: identifier, required: false, references: ItemVersion }
    constraints:
      - "fromItemId differs from toItemId; at most one live link per (fromItemId, toItemId, linkTypeKey) (BR3.2)"
      - "at most one live 'in-context' link per item, never forming a loop (BR3.4)"

  - name: ItemType
    description: A built-in or organisation-defined item type with its fields, versioned like knowledge (Q1).
    attributes:
      - { name: typeKey, type: text, required: true, constraints: "unique within the organisation; built-in keys reserved" }
      - { name: version, type: integer, required: true, min: 1 }
      - { name: name, type: text, required: true, max: 80 }
      - { name: builtIn, type: boolean, required: true }
      - { name: fields, type: list<structured>, required: true, constraints: "each: key, label, kind (text, long-text, number, date, choice, person, item), required, choices" }
      - { name: status, type: enum, required: true, allowed: [active, retired], default: active }
      - { name: proposalId, type: identifier, required: false, references: Proposal, constraints: "empty for built-in types" }
      - { name: approvedBy, type: identifier, required: false, references: User }
      - { name: approvedAt, type: timestamp, required: false }

  - name: LinkType
    description: A built-in or organisation-defined link type, versioned like item types (Q1, summary). U1's "applies-to" is kept as a retired built-in type (BR3.1).
    attributes:
      - { name: linkTypeKey, type: text, required: true, constraints: "unique within the organisation" }
      - { name: version, type: integer, required: true, min: 1 }
      - { name: name, type: text, required: true, max: 80 }
      - { name: builtIn, type: boolean, required: true }
      - { name: status, type: enum, required: true, allowed: [active, retired], default: active }
      - { name: proposalId, type: identifier, required: false, references: Proposal, constraints: "empty for built-in types" }
      - { name: approvedBy, type: identifier, required: false, references: User }
      - { name: approvedAt, type: timestamp, required: false }

  - name: ReviewConfirmation
    description: A "still correct" confirmation of an item, recorded by U7 and shown in history (BR2.5, FR10.4). Unchangeable.
    attributes:
      - { name: confirmationId, type: identifier, required: true, unique: true }
      - { name: itemId, type: identifier, required: true, references: Item }
      - { name: versionId, type: identifier, required: true, references: ItemVersion, constraints: "the version confirmed" }
      - { name: confirmedBy, type: identifier, required: true, references: User }
      - { name: confirmedAt, type: timestamp, required: true }

  - name: OwnershipChange
    description: A system-made change to an item's owners when an owner is deactivated (BR5.2). Unchangeable.
    attributes:
      - { name: ownershipChangeId, type: identifier, required: true, unique: true }
      - { name: itemId, type: identifier, required: true, references: Item }
      - { name: removedOwner, type: identifier, required: true, references: User }
      - { name: reason, type: enum, required: true, allowed: [owner-deactivated] }
      - { name: becameUnowned, type: boolean, required: true }
      - { name: occurredAt, type: timestamp, required: true }
```

## Summary

| Entity | New or extended | Purpose |
|---|---|---|
| Item | Extended | Type key, archived status, review data |
| ItemVersion | Extended | Type fields, applies-to, review period, approval rule and temporary-context fields for contexts, proposer and reason |
| Link | Extended | Organisation link types, in-context links |
| ItemType, LinkType | New | Built-in and organisation types, versioned and changed by proposal |
| OwnershipChange | New | Departed owners removed by the system, shown in history |
| ReviewConfirmation | New | "Still correct" confirmations, shown in history |

"Unowned" and "stale" are worked out when read (BR5.3, BR7.2); they are not stored.
