# Functional Design Questions — U3 knowledge graph

U3 turns U1's thin item, version and link slice into the full knowledge graph: one Item model with types and type fields, append-only versions, typed links, archiving, ownership and review data, unowning on deactivation, graph traversal and text search over approved knowledge (`inception/units-generation/unit-of-work.md`, U3). Its stories are US2.12, US2.14, US3.3, US3.5, US3.7, US5.1 and its part of US5.5.

The team's ownership model (`knowledge/aidlc-shared/ownership-model.md`) left three points to U3. They are Q1 to Q3. What I will assume for the rest is in the summary at the end.

## Q1. [Product owner] How does an organisation add its own item types and fields?

Item types are a base type that each organisation extends (ownership model, decision 9). The seven built-in types stay; an organisation can add types such as "Pricing rule" with fields such as "Region" or "Effective from".

A. Admins add and change types in settings, and the change applies at once. Existing items keep their values; a new required field applies only to items created or changed after it.
B. A type change is itself a proposal that Admins approve, so the history shows who changed the type, why and when, like any other knowledge.
C. Types are fixed per install in a configuration file; organisations cannot change them in the product.
X. Other (please specify)

[Answer]: B

## Q2. [Product owner] What happens to an item when its owners leave?

Owners are always a list with at least one person or group (ownership model, decision 1). When a person is deactivated, U3 receives the "user deactivated" event (US5.5).

A. The person is taken off every item's owners list. An item left with no active person or group as owner is marked "unowned" and goes to Approvers, until an Approver takes ownership through a proposal (US5.5, AC5.5.3).
B. As A, but the departed person stays on the list shown as "former member", so the history of who owned it is visible on the item itself; only active people and groups count as owners.
C. Items never become unowned: when the last owner leaves, the item's context owners become its owners automatically.
X. Other (please specify)

[Answer]: A

## Q3. [Product owner] When an item sits in a context (for example "Context of Team X", owned by the CTO), who decides changes to the item?

The ownership model left open whether a context's owners override, add to, or give way to an item's own owners.

A. Add to. Any one of the item's own owners, or any one of the context's owners, can approve a change to the item.
B. Give way. Only the item's own owners decide; the context's owners are notified and decide only when the item is unowned.
C. Override. The context's owners decide every change to items in it; the item's own owners can propose but not approve.
X. Other (please specify)

[Answer]: X. Other: Depends on if there are any 'meta context' rules which apply - e.g if one of the current business threads (as a high level piece of context) is to cut costs, the decision for discounts should always go to Priya. If it's the other way, which is growth above everything, then it doesn't matter who can approve.

## Q4. [Product owner] Follow-up to Q3: how do higher-level contexts decide who approves?

Reading your answer: a context can carry an approval rule, and a higher-level context (a business thread such as "Cut costs" or "Growth above everything") can set the rule for every context and item inside it. For example, "Cut costs" contains "Sales team rules": under "Cut costs" the rule is "only the item's owners approve", so Priya decides; under "Growth above everything" the rule is "item owners or context owners approve", so Priya or Maria may. The rule itself is knowledge, changed by an approved proposal like any other item.

When contexts sit inside each other and set different rules, which rule applies?

A. The highest-level context's rule wins: a business thread overrides every context inside it. A context with no rule of its own inherits the nearest rule above it; with none anywhere, only the item's owners approve.
B. The nearest context's rule wins: a team context can set its own rule even inside a business thread.
C. The strictest rule wins: whichever rule demands the most specific approver applies.
X. Other (please specify)

[Answer]: A, with: Highest level wins but remember that context can be temporary i.e. cutting of costs may only be a high level piece of context for 6 months until there is a return to profitability etc - this would involve having an agent assess validity of high level context in a certain frame to see if it is still relevant and if not, raise a proposal to remove it. At that point, any discount proposals would be able to be approved by Maria or Priya

## Consolidated Summary Confirmation

Your answers:
- Item types (Q1): organisations add or change their own types and fields through a proposal that Admins approve, so a type change has the same history (who, why, when) as any other knowledge. The seven built-in types stay.
- Departed owners (Q2): the person is taken off every owners list; an item left with no active person or group owner is marked "unowned" and goes to Approvers until one takes it through a proposal.
- Contexts and approval (Q3, Q4): a context can carry an approval rule, and the highest-level context's rule wins over every context and item inside it. A context with no rule inherits the nearest rule above it. For example, under the business thread "Cut costs", only Priya (the item's owner) approves discount changes.
- Temporary contexts (Q4): a high-level context can be temporary, for example "Cut costs" for about 6 months or until the company returns to profitability. U3 stores this on the context: an optional end date and a plain-language "still relevant while" condition. Checking it is a new requirement from your answer, built by later units: on a schedule an AI agent checks whether each temporary context still holds and, if not, raises a proposal to archive it (assessment through U4's AI gateway, scheduling with U7's daily checks, the proposal through U6). When the context is archived, its rule stops applying, and in your example Maria or Priya can then approve.
- Proposal weight (your addition, Q5): any member can support a proposal once, with an optional comment. A proposal shows the number of supporters, broken down by role and team, and a role-weighted score beside it (Admin 3, Approver 2, everyone else 1). Weight informs the decider and never approves anything by itself.
- Feedback loop (your addition, Q6): when a proposal is held back or rejected because of a higher-level context's rule and has 5 supporters or 10% of active people (whichever is smaller; Admins can change the threshold), the system raises a proposal to that context's owners to re-assess it, citing the original proposal and its supporters' comments. Nothing changes until they decide. Support, weight and this loop are new requirements from your answers; U6 (proposals) builds them and U19 shows them. U3's part is working out which higher-level context's rule held a proposal back, so the review goes to the right owners.

What I will assume unless you say otherwise:
- With no approval rule anywhere above an item, any one of the item's owners or of its nearest context's owners can approve (this matches "Maria or Priya" once "Cut costs" is gone).
- An approval rule is one of three: "item owners only", "item owners or context owners", "context owners only". Approvers and Admins still decide unowned items.
- Approval rules are applied by U6 (proposal workflow); U3 stores them on contexts and works out which rule applies to an item.
- A context is an item of type "context" (an eighth built-in type). Items join a context through an "in context" link; contexts can sit inside other contexts, but never in a loop.
- "Applies to" (ownership model, decision 6) is part of an item's content: a list of people, groups or roles it covers, and a list of exceptions (for example "tech leads, except Tom"). It grants no access.
- Link types: governs, part of, depends on, owned by, relates to, supersedes, in context. Organisations can add link types through a proposal, as with item types.
- Archiving keeps every version and link; links to an archived item show "archived" on the other item; nothing is ever deleted.
- An item's review period defaults to the organisation's default (90 days, U2) and a change to it is a proposal recorded in history.
- Text search covers only approved, unarchived items' current versions, and only what the reader's role may see.
- Graph traversal returns directly linked items and items one further link away, as U5 needs.

Does this all look correct before I generate the artifact?

- Looks correct
- Request changes

[Answer]: Looks correct

## Requested Changes Feedback

[Answer]: Here is something additional - proposals need to have something to indicate 'weight' - this is not just seniority but amount of people who want the proposal to be committed. If for example, lots of people agree with the aforementioned 25% discount proposal but the company has a high level cost cutting context applied, a new proposal should be made to assess high level context first. Feedback loops are really important - also it can highlight localised intel which maybe the 'higher ups' don't understand fully

## Q5. [Product owner] Follow-up to your addition: what is a proposal's "weight", and who can add to it?

Proposals today have one proposer and are decided by owners. Your addition gives a proposal visible support from the people who want it, so local knowledge reaches decision makers.

A. Any member (Reader and above) can support a proposal once, with an optional comment saying why. The weight shown is the number of supporters, broken down by role and team. It informs the decider; it never approves anything by itself.
B. As A, but supporters' roles also count into one score (for example Admin 3, Approver 2, everyone else 1), shown beside the count.
C. Only Contributors and above can support; otherwise as A.
X. Other (please specify)

[Answer]: B

## Q6. [Product owner] Follow-up to your addition: when does support trigger a review of the high-level context?

In your example, many people back the 25% discount, but "Cut costs" sends it to Priya only. The feedback loop raises a new proposal asking the "Cut costs" owners to look at that context again first.

A. When a proposal is held back or rejected because of a higher-level context's rule and has reached a support threshold (default: 5 supporters or 10% of active people, whichever is smaller; Admins can change it), the system raises a proposal to the higher-level context's owners to re-assess it. That proposal cites the original proposal and its supporters' comments. Nothing changes until they decide.
B. Any proposal that runs into a higher-level context's rule raises a context review straight away, whatever its support.
C. No automatic proposal: the higher-level context's owners see support counts for proposals affected by their context and decide themselves when to review it.
X. Other (please specify)

[Answer]: A
