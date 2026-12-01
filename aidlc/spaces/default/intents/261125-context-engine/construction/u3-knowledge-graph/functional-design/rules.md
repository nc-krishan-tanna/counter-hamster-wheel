# Business Rules — U3 knowledge graph

The decision logic of the knowledge graph: items and their types, append-only history, links, archiving, ownership, contexts and their approval rules, review periods, reading, search and traversal. Rule IDs are local to this Unit. Answers are `Q<n>` in `functional-design-questions.md`; `summary` is its confirmed summary. U1's rules (`../../u1-walking-skeleton/functional-design/rules.md`) still apply; U3 completes them. Requirements are in `inception/requirements-analysis/requirements.md` (FR1.5, FR1.6, FR3.7, FR3.8 added 2026-11-30 from this stage).

```yaml
rules:
  # BR1 Items and types
  - id: BR1.1
    statement: Every item has exactly one type, either one of the eight built-in types (business rule or policy, process, glossary term, person, team, system, decision, context) or a type the organisation defined.
    category: validation
    applies_to: [Item, ItemType]
    trigger: a proposal that creates an item
    logic: IF a create proposal names a type that is neither built-in nor an active organisation type THEN refuse. An item's type never changes after creation. Items of a type retired later stay fully usable - they can still be changed, re-owned, linked and archived, and their fields are checked against the type version they were last saved with.
    violation: "validation-failed" naming the type
    source: [FR1.1, Q1]
  - id: BR1.2
    statement: An item's type fields are checked against its type's field definitions; a field that became required applies only to items created or changed after it was added.
    category: validation
    applies_to: [ItemVersion, ItemType]
    trigger: a proposal that creates or changes an item
    logic: IF a required field (as of the type version current at proposal time) is missing, or a value does not match its field kind, THEN refuse. Existing versions are never re-validated.
    violation: "validation-failed" naming the field
    source: [FR1.1, Q1]
  - id: BR1.3
    statement: Organisation item types, their fields, and organisation link types are created or changed only through a proposal approved by an Admin; each change is a new, unchangeable type version.
    category: authorization
    applies_to: [ItemType, LinkType]
    trigger: a type proposal is approved
    logic: Only an Admin may approve; built-in types and built-in link types cannot be changed or removed; a type in use can be retired (no new items or new links of it; existing ones keep working, BR1.1) but never deleted.
    violation: "forbidden" for a non-Admin decider; "validation-failed" for a built-in type
    source: [FR1.1, Q1]
  - id: BR1.4
    statement: Every item version has a title of 1 to 200 characters and non-empty content; "why" is optional.
    category: validation
    applies_to: [ItemVersion]
    trigger: a proposal that creates or changes an item
    logic: IF the title or content is empty, or the title is too long, THEN refuse.
    violation: "validation-failed" naming the field
    source: [FR1.2]

  # BR2 History
  - id: BR2.1
    statement: Every approved change creates one new, unchangeable item version, and the item points at its latest version.
    category: constraint
    applies_to: [Item, ItemVersion]
    trigger: an approved proposal is applied by U6
    logic: In one transaction, add the version with the next number, move the item's current version to it, and record the links it adds or removes. If the item's current version is no longer the proposal's base version, refuse (U6 marks the proposal out of date).
    violation: "proposal-out-of-date"
    source: [FR2.1, FR3.5]
  - id: BR2.2
    statement: No role can edit or delete history; no operation exists that does.
    category: constraint
    applies_to: [ItemVersion, Link, OwnershipChange]
    trigger: any attempt
    logic: The product offers no edit or delete of versions, link records or ownership changes, and the database refuses updates and deletes of them.
    violation: refused
    source: [NFR9]
  - id: BR2.3
    statement: An item's history lists every change with who proposed it, who approved it, when and why, and gives a before-and-after comparison that marks each difference in words.
    category: policy
    applies_to: [ItemVersion]
    trigger: history read
    logic: History lists versions, system ownership changes (BR5.2) and "still correct" confirmations (BR2.5), newest first. For each version after the first, compare it with the one before field by field and for links; each difference is labelled added, removed or changed in text.
    violation: not applicable
    source: [FR2.1, FR2.2]
  - id: BR2.5
    statement: A "still correct" confirmation resets an item's review date without a new version and is recorded in the item's history with who confirmed and when.
    category: policy
    applies_to: [Item, ReviewConfirmation]
    trigger: U7 records a confirmation
    logic: In one transaction, add an unchangeable ReviewConfirmation and set the item's lastReviewedAt and lastReviewedBy. History (BR2.3) lists confirmations beside versions and ownership changes. Who may confirm is U7's rule (Readers may not, AC5.4.3).
    violation: not applicable
    source: [FR10.4]
  - id: BR2.4
    statement: A change to an item's review period, owners or context is a change like any other, made by an approved proposal and shown in history.
    category: policy
    applies_to: [Item, ItemVersion]
    trigger: an approved proposal
    logic: The review period, owners and context links are part of the version.
    violation: not applicable
    source: [FR10.1, FR2.1]

  # BR3 Links
  - id: BR3.1
    statement: A new link's type is one of the built-in link types (governs, part of, depends on, owned by, relates to, supersedes, in context) or an active organisation link type. U1's "applies to" link type is kept as a retired built-in type, so links made in U1 stay readable; "applies to" is now part of an item's content (BR8.5).
    category: validation
    applies_to: [Link, LinkType]
    trigger: a link proposal
    logic: IF a new link's type is unknown or retired THEN refuse. Existing links of a retired type stay live and can be removed.
    violation: "validation-failed" naming the link type
    source: [FR1.3, summary]
  - id: BR3.2
    statement: An item cannot link to itself, there is at most one live link of a type between two items, and a link to an archived item cannot be added.
    category: validation
    applies_to: [Link]
    trigger: a link proposal
    logic: Refuse a self-link, a duplicate live link, or a new link to an archived item.
    violation: "validation-failed"
    source: [FR1.3]
  - id: BR3.3
    statement: Adding or removing a link is done by an approved proposal; both items then show it (or stop showing it), and both items' history records it.
    category: policy
    applies_to: [Link]
    trigger: an approved link proposal
    logic: The link records the version that added it and, when removed, the version that removed it; both ends' history lists it.
    violation: not applicable
    source: [FR1.3, FR3.1]
  - id: BR3.4
    statement: "In context" links never form a loop; an item is in at most one context.
    category: validation
    applies_to: [Link]
    trigger: an "in context" link proposal
    logic: IF the target context is the item itself or one of the item's descendant contexts, or the item already has a live "in context" link, THEN refuse. Applying any "in context" change first takes the organisation's context lock (one per organisation, held to the end of the transaction), so two concurrent changes cannot together make a loop.
    violation: "validation-failed"
    source: [FR1.5, summary]

  # BR4 Archiving
  - id: BR4.1
    statement: An item is archived only by an approved proposal with a reason; an archived item is no longer shown on the map, in lists, search or answers, and its history stays readable.
    category: policy
    applies_to: [Item]
    trigger: an approved archive proposal
    logic: Set status archived in a new version; read and search exclude archived items unless history is asked for.
    violation: not applicable
    source: [FR3.1, FR2.1]
  - id: BR4.2
    statement: Links to an archived item stay in place and are shown as "archived" on the other item.
    category: policy
    applies_to: [Link]
    trigger: item read
    logic: A live link whose other end is archived is returned with state archived.
    violation: not applicable
    source: [FR1.3]
  - id: BR4.3
    statement: Nothing is ever deleted; archiving is the only way to remove an item.
    category: constraint
    applies_to: [Item]
    trigger: any attempt
    logic: No delete operation exists for items.
    violation: not applicable
    source: [NFR9]

  # BR5 Ownership
  - id: BR5.0
    statement: An item's current owners are its current version's owners minus every person a later ownership change removed; every read, approver lookup and new version starts from the current owners.
    category: calculation
    applies_to: [Item, ItemVersion, OwnershipChange]
    trigger: any read of owners; a proposal that copies owners forward
    logic: currentOwners = currentVersion.owners minus removedOwner of each OwnershipChange after currentVersion. A change proposal's owners default to currentOwners. When a change is applied, any owner who is deactivated at that moment is dropped from the new version's owners (BR5.1 refuses listing a deactivated person on purpose), so a removed person is never copied back. applyApprovedChange and the deactivation job both lock the item row first, so they run one after the other for an item. A person who is later reactivated can be listed again by a new proposal.
    violation: not applicable
    source: [FR1.2, Q2]
  - id: BR5.1
    statement: Owners are a list holding at least one active person or group allowed to own (U2's canOwn); a deactivated person cannot be listed; AI agents may be listed but never count as an owner who can approve.
    category: validation
    applies_to: [ItemVersion]
    trigger: a proposal that sets owners
    logic: IF any entry is a deactivated person, or no entry is an active person or group that U2's canOwn allows, THEN refuse.
    violation: "validation-failed" naming the owners field
    source: [FR1.2, FR11.4]
  - id: BR5.2
    statement: When a person is deactivated, they are taken off every item's owners list; this is the one change made without a proposal, and it is recorded in each item's history as made by the system with the reason "owner deactivated".
    category: policy
    applies_to: [Item, OwnershipChange]
    trigger: user.deactivated job
    logic: For every item whose current owners list the person, record an ownership change removing them. Also, for every group the person belonged to that now has no active member, find the items that group owns and check BR5.3 for each. Running the job twice changes nothing more.
    violation: not applicable
    source: [FR1.4, Q2]
  - id: BR5.3
    statement: An item with no active person or group left as owner is "unowned"; Approvers and Admins are notified and decide its proposals.
    category: policy
    applies_to: [Item]
    trigger: ownership change; item read
    logic: unowned = no current owners entry (BR5.0) is an active person or a group with at least one active member. When an item becomes unowned, whether its last person left or its owning group lost its last active member (BR5.2), notify U2's approvers through U7's Notify once.
    violation: not applicable
    source: [FR1.4, FR3.3, Q2]
  - id: BR5.4
    statement: An unowned item is owned again when an approved proposal sets new owners.
    category: policy
    applies_to: [Item]
    trigger: an approved proposal that sets owners
    logic: As BR2.4; the item is no longer unowned.
    violation: not applicable
    source: [FR1.4, Q2]

  # BR6 Contexts and approval rules
  - id: BR6.1
    statement: A context is an item of type "context"; items join it through an "in context" link, and contexts can sit inside other contexts.
    category: constraint
    applies_to: [Item, Link]
    trigger: link proposal
    logic: The target of an "in context" link must be a context item (and BR3.4).
    violation: "validation-failed"
    source: [FR1.5, summary]
  - id: BR6.2
    statement: A context may carry one approval rule - "item owners only", "item owners or context owners", or "context owners only" - set and changed by an approved proposal like any other field.
    category: validation
    applies_to: [ItemVersion]
    trigger: a proposal on a context item
    logic: The rule is a field of the context's version; any other value is refused.
    violation: "validation-failed"
    source: [FR1.5, Q3]
  - id: BR6.3
    statement: The rule that applies to an item is the rule of the highest-level unarchived context above it that has one; with none, any one of the item's owners or its nearest context's owners can approve.
    category: calculation
    applies_to: [Item]
    trigger: a request for who may approve
    logic: Walk the "in context" chain upwards from the item (or, for a create proposal, from the proposed context), stopping at a context with no parent; the chain is finite because BR3.4 forbids loops, and a walk longer than 50 steps is treated as an error. An archived context is passed through - its rule does not count, but contexts above it still do. The highest context with a rule gives the rule and is the governing context. With no rule found, the default rule is "item owners or context owners" using the nearest unarchived context; with no context, "item owners only".
    violation: not applicable
    source: [FR1.5, Q4, summary]
  - id: BR6.4
    statement: The approvers of a change are worked out from the applying rule; for an unowned item they are U2's approvers.
    category: calculation
    applies_to: [Item]
    trigger: U6 asks who may approve
    logic: The item's owners are its current owners (BR5.0), or for a create proposal the proposed owners. A rule set by a governing context uses that governing context's owners - item owners only -> the item's owners; item owners or context owners -> the item's owners plus the governing context's owners; context owners only -> the governing context's owners. The default rule (no governing context) uses the nearest unarchived context's owners. Expand groups to their active members; exclude agents. IF the result is empty THEN the item is treated as unowned and U2's approvers decide.
    violation: not applicable
    source: [FR3.3, FR1.5, Q3]
  - id: BR6.5
    statement: When the applying rule came from a higher-level context, U3 names that governing context, so a held-back proposal's review goes to its owners.
    category: calculation
    applies_to: [Item]
    trigger: U6 asks who may approve
    logic: Return the governing context's item id with the approvers; none when the default rule applied.
    violation: not applicable
    source: [FR3.8, Q6]
  - id: BR6.6
    statement: A context may be temporary, with an optional end date and a plain-language "still relevant while" condition; archiving it stops its rule applying at once.
    category: policy
    applies_to: [ItemVersion]
    trigger: context read; archive
    logic: The end date and condition are fields of the context's version. Past the end date, the context is listed as due for review; its rule keeps applying until it is archived by an approved proposal.
    violation: not applicable
    source: [FR1.6, Q4]

  # BR7 Review period and freshness data
  - id: BR7.1
    statement: Each item has its own review period in days; when none is given it takes the organisation's default at creation.
    category: calculation
    applies_to: [Item]
    trigger: create proposal
    logic: reviewPeriodDays = proposal value, ELSE OrganisationSettings.defaultReviewPeriodDays (U2).
    violation: not applicable
    source: [FR10.1]
  - id: BR7.2
    statement: An item is stale when today is past its last review date plus its review period; approval of a change or a "still correct" confirmation (U7) sets the last review date.
    category: calculation
    applies_to: [Item]
    trigger: item read; daily check (U7)
    logic: stale = now > lastReviewedAt + reviewPeriodDays, in UTC days. The status is returned as the word "stale".
    violation: not applicable
    source: [FR10.2, FR10.4]

  # BR8 Reading, search and traversal
  - id: BR8.1
    statement: An item read returns its current version's content, why, type fields, sources, links (with archived ends marked), owners or "unowned", applies-to, review period, last review date and freshness; a source the reader may not see shows "restricted" instead of its excerpt.
    category: authorization
    applies_to: [Item]
    trigger: item read
    logic: Role check through U2's Access; source visibility follows U2's sensitive-content policy.
    violation: "not-found" for another organisation's item (U1)
    source: [FR9.5, FR1.2, FR12.2]
  - id: BR8.2
    statement: Text search covers only the current versions of approved, unarchived items, limited by the reader's role.
    category: authorization
    applies_to: [Item]
    trigger: search
    logic: Search title, content, why and text type fields; exclude archived items and pending proposals.
    violation: not applicable
    source: [FR11.5, FR7.2]
  - id: BR8.3
    statement: Traversal returns an item's directly linked items and, when asked, items one further link away, for both ends of a link.
    category: calculation
    applies_to: [Link]
    trigger: neighbours request (U5, U6)
    logic: Depth 1 or 2 over live links, both directions, excluding archived items unless asked.
    violation: "validation-failed" for any other depth
    source: [FR4.1]
  - id: BR8.4
    statement: The graph can be read as it stood at any past time, so the map can replay items in the order they were approved.
    category: calculation
    applies_to: [Item, Link]
    trigger: graph read with a time
    logic: Return each item's version current at that time and links live at that time, ordered by approval time then item id.
    violation: not applicable
    source: [FR9.3]
  - id: BR8.5
    statement: "Applies to" lists the people, groups or roles a rule covers and its exceptions; it is content and grants no access.
    category: validation
    applies_to: [ItemVersion]
    trigger: proposal
    logic: Each entry names an active person, a group or a role of this organisation; exceptions must name people or groups.
    violation: "validation-failed" naming the entry
    source: [FR1.2, summary]
```

## Rules summary

| Group | Rules | What they decide |
|---|---|---|
| Items and types | BR1.1 to BR1.4 | Built-in and organisation types, field checks, type changes by Admin-approved proposal |
| History | BR2.1 to BR2.5 | One unchangeable version per approved change; no edit or delete; who, when, why and before/after; confirmations recorded |
| Links | BR3.1 to BR3.4 | Link types, no duplicates or self-links, changes by proposal, no context loops |
| Archiving | BR4.1 to BR4.3 | Archive by proposal, archived ends shown, no delete |
| Ownership | BR5.0 to BR5.4 | Current owners, valid owners, removal on deactivation, unowned items (including emptied groups), re-owning |
| Contexts | BR6.1 to BR6.6 | Contexts, approval rules, highest level wins, approvers, governing context, temporary contexts |
| Freshness data | BR7.1, BR7.2 | Review period default, stale calculation |
| Reading | BR8.1 to BR8.5 | Item read, search, traversal, point-in-time graph, applies-to |
