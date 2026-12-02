# Functional Design Questions — U5 impact assessment

U5 works out, for a proposed change, what else it affects, whether it contradicts approved knowledge, and how risky it is (FR4.1 to FR4.4; stories US2.9 and US2.10). Already settled and not asked: the result's shape (contract C1 `Assessment`: status, risk level, reasons, directly affected, one link further, contradictions); one interface `assess` used by proposals (U6), questions (U14) and the sandbox (U17) (contract C7); blast radius is direct links plus one further link, read through U3's `neighbours`; the contradiction check calls the AI model through U4's gateway with the `contradiction` task, and an unavailable model is a normal result, not an error (contract C5). Requirements leave the exact risk rules to this stage (requirements "Open questions"). Each first option is my recommendation.

## Q1. [Product] How is the risk level worked out?

FR4.2 says the risk level rests at least on the type of item changed, how many items are affected, and whether it contradicts approved knowledge; AC2.10.1 says a contradiction makes it at least Medium. The approver sees the level and the reasons.

A. Fixed rules anyone can read, each adding a reason: start at Low; Medium if a contradiction is found, 5 or more items are affected, the item is a business rule, decision or context, or the change archives an item that other items link to; High if a contradiction is with a business rule or decision, 15 or more items are affected, or the item is a context with an approval rule. The highest level reached wins (Recommended: same answer every time, easy to explain and test, no AI cost)
B. The AI model sets the level and writes the reasons, with the fixed rules in A as a floor it cannot go below
C. The fixed rules in A, with the thresholds (5, 15) and the item types that raise the level set by each organisation's Admins
X. Other (please specify)

[Answer]: C

## Q2. [Product] Which approved items does the contradiction check compare the change against?

Each item sent to the AI model costs time and money, and the call has 30 seconds. A conflicting rule is not always linked to the item being changed (in AC2.10.1 the 15% and 20% discount rules may not be linked).

A. The directly affected items and those one link further, plus up to 20 approved items found by searching with the changed item's title and content, items of the same type first (Recommended: finds unlinked conflicts like AC2.10.1 and keeps each call small)
B. Only the directly affected items and those one link further
C. Every approved item of the same type in the organisation
X. Other (please specify)

[Answer]: A

## Q3. [Product] When does a proposal get assessed, and when again?

Proposals store their latest assessment (contract C1, `getProposal`); the sandbox and the live preview while drafting (`POST /assessments`) are never stored.

A. When the proposal is raised, and again whenever it is edited or marked out of date because its item changed; the approver always sees the latest one with the time it was made (Recommended: the approver never decides on a stale assessment)
B. Only when the proposal is raised
C. Every time someone opens the proposal
X. Other (please specify)

[Answer]: A

## Q4. [Product] What does the approver see when the AI model is unavailable?

AC2.9.3 says the proposal says "assessment unavailable" and still lists the directly linked items. Blast radius and the fixed rules do not need the AI model; only the contradiction check does.

A. Both lists of affected items and a risk level from the other rules, marked "contradiction check unavailable, risk may be higher"; the check is retried in the background (backing off up to 5 minutes, as for other AI jobs) and the assessment updates when it succeeds (Recommended: the approver loses only the part that needs AI, and gets it later without doing anything)
B. Both lists of affected items, no risk level, and "assessment unavailable" until someone opens the proposal again after the model is back
C. Only the directly linked items and "assessment unavailable", as in AC2.9.3 word for word
X. Other (please specify)

[Answer]: X. Other: C plus retry (only the directly linked items and "assessment unavailable", as in AC2.9.3; the check is retried in the background and the assessment updates when it succeeds)

## Consolidated Summary Confirmation

- Q1 Risk level: fixed rules that anyone can read, each adding a reason, with the highest level reached winning. Each organisation's Admins set the thresholds and the item types that raise the level. Defaults: Medium for a contradiction, 5 or more affected items, a business rule, decision or context, or archiving an item others link to; High for a contradiction with a business rule or decision, 15 or more affected items, or a context with an approval rule. A contradiction always gives at least Medium, whatever the settings (AC2.10.1).
- Q2 Contradiction check: compares the change with the directly affected items, those one link further, and up to 20 approved items found by searching the changed item's title and content, same type first.
- Q3 When: a proposal is assessed when it is raised, and again when it is edited or marked out of date; the approver sees the latest assessment and when it was made. Sandbox and live-preview assessments are never stored.
- Q4 AI model unavailable: the proposal shows only the directly linked items and "assessment unavailable" (AC2.9.3); the assessment is retried in the background, backing off up to 5 minutes, and the full assessment replaces it when it succeeds.

Does this all look correct before I generate the artifact?

- Looks correct
- Request changes

[Answer]: Looks correct
