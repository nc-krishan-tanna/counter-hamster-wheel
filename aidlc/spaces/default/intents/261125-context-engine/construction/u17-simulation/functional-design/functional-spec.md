# Functional Specification — U17 simulation

U17 implements stories US3.8 (try a change in a sandbox: AC3.8.1, AC3.8.2, AC3.8.3) and US3.9 (run an AI scenario: AC3.9.1, AC3.9.2, AC3.9.3) from `inception/user-stories/stories.md`, for FR9.6 and FR4.4 in `requirements.md`. It is the U17 unit of `unit-of-work.md` and the Simulation building block of `components.md`. It is a library inside `api` (component Simulation) behind three routes in the `simulation` tag (contract C1). It depends on U3 (reads), U4 (AI gateway, task `scenario`) and U5 (assessment) and, for the last step only, on today's proposal path. U18 builds the Simulate screen (S7). Entities are in `entities.md`, rules in `rules.md`; answers are `Q<n>` in `functional-design-questions.md`.

## Decisions taken in this stage

| Decision | From |
|---|---|
| Contributors, Approvers and Admins can use the sandbox; Readers do not see Simulate | Q1 |
| A sandbox is saved for 24 hours from its last use, then deleted for good; only its creator can open it | Q2 |
| "Turn this into a proposal" raises a real proposal now through today's proposal path with a reason, carries the sandbox's assessment, and closes the sandbox | Q3 |
| A scenario is given the process, items linked to it and one link further, with the sandbox's changes swapped in; citations outside that set are dropped | Q4 |

## Additive changes to contracts

- C1 `POST /sandboxes`: body `{ changes[] }` (U5 `ProposedChange` shape plus `owners` on a create, limits as `POST /assessments`); response is the `SandboxSession` with its `Assessment`. Contributor or higher. It waits on the AI model, so it joins `/assessments` in C1's 30-second timeout list (BR3.7).
- The proposal path (U1) is split without changing its behaviour into a part that runs inside a caller's transaction and the existing entry point (BR4.3).
- C1 `POST /sandboxes/{sandboxId}/scenarios`: body `{ processItemId, prompt }`; response is the `ScenarioRun`. A model that is down is a `200` with status `unavailable`. `429 rate-limited` beyond the limit. Contributor or higher, creator only.
- C1 `POST /sandboxes/{sandboxId}/draft` (operationId `sandboxToDraft`): body `{ reason }` with an `Idempotency-Key`; today it returns the raised proposals (one per changed item) together with the sandbox's `Assessment`. When U6 adds drafts, the same route may open a draft first; the web app is unaffected. Additive inside `/v1`; the contract's summary line "Turn the sandbox into a draft" is read as "into a proposal or draft".
- C1 schemas `SandboxSession`, `ScenarioRun` and `Citation` are added to the `simulation` tag.
- C6 (jobs): a recurring sweep `sandbox.expire` deletes expired sandboxes and their runs at least hourly (BR2.5).
- U17 adds two tables, `sandbox_sessions` and `scenario_runs`, with the organisation on each and row-level security (BR1.3).

## Workflows

### W1 Create a sandbox and see its impact (AC3.8.1)

1. Check the role is Contributor or above (BR1.1). Take the organisation from the request (BR1.3).
2. Validate the changes: 1 to 20, field limits, named items readable by the creator's role (BR2.1).
3. Record each changed item's current approved version as `baseVersionId` (BR2.2).
4. Call U5 `assess` with subject `sandbox`, the creator's role and the changes. If the model is down, keep the "unavailable" result and carry on (BR2.3).
5. Save the sandbox with the assessment, `lastUsedAt` now and `expiresAt` 24 hours later (BR2.5).
6. Return the sandbox: the directly affected items, the items one link further, the risk level and reasons (AC3.8.1).

### W2 Run a scenario (AC3.9.1, AC3.9.2, AC3.9.3)

1. Open the sandbox for its creator only; refresh its expiry (BR1.2, BR2.5). Check the limit (BR3.7).
2. Validate the process item and the prompt (BR3.1).
3. Build the set: U3 neighbours of the process at depth 2, with the sandbox's text swapped in, archived items removed and created items added where they join the set (BR3.2). Cut it to 50 items and 2,000 characters each (BR3.3).
4. Call U4 `complete` with task `scenario`, the prompt, the set and the output schema (BR3.4).
5. If the result is `unavailable` or `invalid-output`, store and return a run with status `unavailable` and stop (BR3.6, AC3.9.3).
6. Keep only citations that name a sent item and mark each `approved` or `sandbox` (BR3.5). Store and return the run: the walkthrough, its citations and how many were dropped (AC3.9.1, AC3.9.2).

Running the same scenario in a sandbox with no changes and in one that changes a cited rule gives a walkthrough built from the approved text and from the changed text respectively, and the citation says which (AC3.9.2).

### W3 Leave without converting (AC3.8.2)

1. The person leaves the screen or does nothing. No call is made and nothing is created.
2. After 24 hours without use the sandbox and its runs are deleted (BR2.5). No item, version, link or proposal exists for it at any point (BR2.4).

### W4 Turn the sandbox into a proposal (AC3.8.3)

0. If the `Idempotency-Key` already raised proposals, return them (without the assessment, as the sandbox is gone) and stop (BR4.3).
1. Open the sandbox for its creator; check the role and the reason (BR1.1, BR1.2, BR4.1).
2. For each changed item, compare its current approved version with the stored `baseVersionId`; refuse with `409` if any moved (BR4.4).
3. In one transaction: raise one proposal per changed item through the inside-a-transaction part of the proposal path, with the reason and the creator's identity; delete the sandbox and its runs (BR4.1, BR4.3).
4. Return the proposals with the sandbox's stored assessment, unchanged (BR4.2).

## State: SandboxSession

| From | Event | To |
|---|---|---|
| (none) | Created with its assessment | Open |
| Open | Any successful use | Open (expiry moves to 24 hours from now) |
| Open | 24 hours without use | Deleted |
| Open | Turned into a proposal | Deleted (proposal exists) |

## Entity relationships (derived from entities.md)

```mermaid
erDiagram
    ORGANISATION ||--o{ SANDBOXSESSION : owns
    USER ||--o{ SANDBOXSESSION : creates
    SANDBOXSESSION ||--o{ SCENARIORUN : holds
    SCENARIORUN ||--o{ CITATION : cites
```

Text fallback: an organisation owns many sandboxes; a user creates many; a sandbox holds many scenario runs; a run cites many items.

## Rules summary (derived from rules.md)

| Group | Rules | What they decide |
|---|---|---|
| Access and isolation | BR1.1 to BR1.4 | Contributor and above; creator only; one organisation; creator's read access |
| Sandbox | BR2.1 to BR2.5 | Same limits as the live preview; base versions; assessed once; no real change; 24 hours |
| Scenarios | BR3.1 to BR3.7 | One process and prompt; sandbox text swapped in; bounded; cited; unavailable is normal; rate limit |
| Turn into a proposal | BR4.1 to BR4.4 | Reason; same assessment; one closing step; stale base refused |

## Sources

- [Q1] Who can use the sandbox: Contributors and above.
- [Q2] How long a sandbox is kept: 24 hours from last use, creator only.
- [Q3] "Turn this into a proposal": raise a real proposal now, carrying the sandbox's assessment.
- [Q4] What the AI reads for a scenario: process plus two links, sandbox text swapped in.
- [desc] Unit U17: sandbox sessions, assessment of a hypothetical change, and AI scenario runs; nothing touches real knowledge.

## Assumptions & Open Questions

- [assumption] The scenario prompt limit of 2,000 characters and the sandbox-to-proposal `409` on a stale base are design choices not asked in the questions; U18 and U6 may change them without changing U17's shape.
- [assumption] The scenario rate limit reuses U5's mechanism; its number is chosen at code generation next to U5's 30 a minute.
- [assumption] U6 will later store the assessment on each proposal; until then U17 returns it beside the proposals and nothing stores it. U6 must accept an optional assessment on the proposal path's input.
