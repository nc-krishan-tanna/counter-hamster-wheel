# Business Rules — U17 simulation

The decision logic of the sandbox: who may use it, how a sandbox is made and kept, how scenarios are run, and how a sandbox becomes a proposal. Rule IDs are local to this Unit. They follow `unit-of-work.md`, `requirements.md` and `components.md`. Answers are `Q<n>` in `functional-design-questions.md`.

```yaml
rules:
  # BR1 Access and isolation
  - id: BR1.1
    statement: Only Contributors, Approvers and Admins may create a sandbox, run a scenario or turn a sandbox into a proposal.
    category: authorization
    applies_to: [SandboxSession, ScenarioRun]
    trigger: POST /sandboxes, POST /sandboxes/{sandboxId}/scenarios, POST /sandboxes/{sandboxId}/draft
    logic: IF the caller's role is Reader THEN refuse. The role is taken from the request's principal and is stored on the sandbox as actorRole.
    violation: "403 forbidden"
    source: [FR9.6, FR11, Q1]
  - id: BR1.2
    statement: A sandbox can be opened only by the person who created it.
    category: authorization
    applies_to: [SandboxSession]
    trigger: every call that names a sandboxId
    logic: IF the sandbox does not exist, belongs to another user or organisation, or has expired THEN answer as if it does not exist.
    violation: "404 not-found (never reveals that it exists)"
    source: [Q2, NFR14]
  - id: BR1.3
    statement: Everything U17 reads or writes stays inside the request's organisation.
    category: constraint
    applies_to: [SandboxSession, ScenarioRun]
    trigger: every call
    logic: The organisation comes from the request's database connection, never from the caller's input; sandbox tables carry the organisation and use row-level security. Isolation tests cover a second organisation for every route.
    violation: "none reachable (row-level security hides other organisations' rows)"
    source: [NFR14]
  - id: BR1.4
    statement: U17 reads knowledge only with the access of the sandbox's creator, so a sandbox or scenario never shows an item its creator could not see.
    category: authorization
    applies_to: [SandboxSession, ScenarioRun]
    trigger: create, scenario run
    logic: Every U3 read and search, and the U5 assessment, uses the stored actorRole (the same access rule U5 follows).
    violation: "none (items outside the role are never read)"
    source: [NFR6, FR11]

  # BR2 Sandbox
  - id: BR2.1
    statement: A sandbox change has the same shape and limits as the live impact preview.
    category: validation
    applies_to: [SandboxChange]
    trigger: POST /sandboxes
    logic: "1 to 20 changes; title at most 200 and content at most 20,000 characters; every update, archive, link and unlink must name an item of this organisation that the creator's role can read; every action and typeKey must be valid (same checks as the input rules of U5's live preview). Each item is changed at most once, because a proposal is for one item. A create must carry its owners, as today's proposal path requires, and each create is given an item id when the sandbox is made, so scenarios can cite it and conversion keeps it. A change the proposal path could not express is refused here (BR4.1)."
    violation: "422 validation-failed with the field named"
    source: [FR9.6, FR4.4]
  - id: BR2.2
    statement: Making a sandbox records the version each changed item had at that moment.
    category: policy
    applies_to: [SandboxChange]
    trigger: POST /sandboxes
    logic: For each change that names an existing item, read its approved version from U3 and store it as baseVersionId.
    violation: none (policy)
    source: [FR9.6]
  - id: BR2.3
    statement: Making a sandbox assesses it with U5 once; the sandbox then never changes.
    category: policy
    applies_to: [SandboxSession]
    trigger: POST /sandboxes
    logic: Call U5 assess with subject sandbox, the stored actorRole and the changes, unchanged. Store the returned Assessment on the sandbox, including a contradiction-check-unavailable result; do not retry (U5 never retries a down model). The response is the sandbox with that assessment, so the blast radius and risk level are shown (AC3.8.1).
    violation: none (a model that is down is a normal result, not an error)
    source: [FR4.4, FR9.6, AC3.8.1]
  - id: BR2.4
    statement: Nothing in a sandbox touches real knowledge.
    category: constraint
    applies_to: [SandboxSession, ScenarioRun]
    trigger: every U17 call except the turn-into-proposal call
    logic: U17 reads items through U3 and writes only its own two tables. Leaving a sandbox, letting it expire or never converting it creates no item, version, link or proposal.
    violation: none (constraint)
    source: [FR9.6, AC3.8.2]
  - id: BR2.5
    statement: A sandbox lives 24 hours from its last use, then is deleted for good.
    category: policy
    applies_to: [SandboxSession, ScenarioRun]
    trigger: every call that names a sandbox; a recurring sweep
    logic: A successful create, open, scenario run or conversion attempt sets lastUsedAt to now and expiresAt to lastUsedAt plus 24 hours. A sandbox past expiresAt is treated as not found at once (BR1.2) and deleted, with its scenario runs, by a sweep that runs at least hourly. Only the creator can delete it earlier, by leaving without converting.
    violation: none (policy)
    source: [Q2, AC3.8.2]

  # BR3 Scenarios
  - id: BR3.1
    statement: A scenario runs through one approved process item with a plain-language prompt.
    category: validation
    applies_to: [ScenarioRequest]
    trigger: POST /sandboxes/{sandboxId}/scenarios
    logic: processItemId must name an approved, unarchived item of this organisation that the creator's role can read; prompt must be non-empty after trimming and at most 2,000 characters. The process may be an item the sandbox changes, in which case its changed text is the process; if the sandbox archives it, refuse.
    violation: "422 validation-failed with the field named"
    source: [FR9.6, AC3.9.1]
  - id: BR3.2
    statement: The AI is given the process, the approved items linked to it and one link further, with the sandbox's changes swapped in.
    category: policy
    applies_to: [ScenarioRun]
    trigger: before the AI call
    logic: "Start from U3 neighbours at depth 2 for the process. Replace each item the sandbox updates with the sandbox's text, remove each item it archives, and add each item it creates when a sandbox link or an existing link joins it to the set. Apply sandbox link and unlink changes to the neighbour set before the depth is counted. The same set is used whether or not the sandbox has changes that touch it."
    violation: none (policy)
    source: [AC3.9.2, Q4]
  - id: BR3.3
    statement: What is sent to the model is bounded so the call fits the 30-second budget.
    category: constraint
    applies_to: [ScenarioRun]
    trigger: before the AI call
    logic: "At most 50 items, in this order: the process, directly linked, one link further (each group in U3's order). Each is sent as its id, type, title and the first 2,000 characters of its content. Items beyond 50 are left out and the result says how many were not used."
    violation: none (constraint)
    source: [C5, Q4]
  - id: BR3.4
    statement: The walkthrough is one AI call with the scenario task and must cite the items it used.
    category: policy
    applies_to: [ScenarioRun, Citation]
    trigger: after BR3.3
    logic: Call U4 complete with task scenario, the prompt, the bounded set and an output schema of { walkthrough, citations[{ itemId, note? }] }. The organisation's model settings are used and callers never name a model (C5).
    violation: none (policy)
    source: [AC3.9.1, C5]
  - id: BR3.5
    statement: A citation is kept only if it names an item that was sent, and it says which version the walkthrough used.
    category: validation
    applies_to: [Citation]
    trigger: after the AI call
    logic: Drop every citation whose itemId was not in the set sent; count them in citationsDropped. Mark each kept citation usedVersion sandbox when the item is one the sandbox changed or created, otherwise approved. A walkthrough with no kept citation is still returned, and its result states that it cited no rule.
    violation: none (validation drops, never fails)
    source: [AC3.9.1, AC3.9.2, Q4]
  - id: BR3.6
    statement: When the AI model is unavailable the scenario says so and nothing else changes.
    category: policy
    applies_to: [ScenarioRun]
    trigger: U4 returns unavailable or invalid-output
    logic: Store and return a run with status unavailable, no walkthrough and no citations, with the 200 response the screen shows. Do not retry in the background. The sandbox, its assessment and its other runs are unchanged.
    violation: none (unavailable is a normal answer)
    source: [AC3.9.3, C5]
  - id: BR3.7
    statement: Making a sandbox and running a scenario are limited per organisation the same way assessments are.
    category: constraint
    applies_to: [SandboxSession, ScenarioRun]
    trigger: POST /sandboxes, POST /sandboxes/{sandboxId}/scenarios
    logic: Making a sandbox counts as one live preview assessment against U5's per-organisation limit. Scenario runs use the same limit mechanism on their own count. Beyond either limit answer 429 rate-limited with Retry-After.
    violation: "429 rate-limited with Retry-After"
    source: [NFR1, C1]

  # BR4 Turn into a proposal
  - id: BR4.1
    statement: Turning a sandbox into proposals needs a reason, raises one proposal per changed item, and still follows today's proposal rules.
    category: validation
    applies_to: [SandboxToProposalRequest, SandboxChange]
    trigger: POST /sandboxes/{sandboxId}/draft
    logic: "reason must be non-empty after trimming. The caller must still be a Contributor or above (BR1.1). Today's proposal path raises one proposal for one item, so each changed item becomes one proposal with the same reason and the creator's identity: create becomes kind create (using the item id the sandbox gave it and its owners), update becomes change, link becomes add-link, unlink becomes remove-link, and archive becomes a change that archives, where the proposal path can express it. A sandbox change that the proposal path cannot express, or a create without owners, is refused when the sandbox is made (BR2.1), never at conversion. U17 adds no proposal rules of its own; each proposal passes the proposal path's own checks."
    violation: "422 validation-failed (reason) or the proposal path's own refusal for the item"
    source: [AC3.8.3, FR9.6]
  - id: BR4.2
    statement: The proposals carry the same assessment the sandbox showed.
    category: policy
    applies_to: [SandboxSession]
    trigger: POST /sandboxes/{sandboxId}/draft
    logic: "Do not assess again. Return the sandbox's stored Assessment, unchanged, together with the proposals, so the person sees the same blast radius and risk level (AC3.8.3). Today's proposal path has no place to store an assessment and no revision (U6 adds both), so U17 does not store one either. U6 takes over by adding an optional assessment to the proposal path's input; U17 then passes the stored Assessment through it unchanged. A stored contradiction-check-unavailable result is carried as it is, and U6 retries it as it does for any proposal."
    violation: none (policy)
    source: [AC3.8.3, FR4.4, Q3]
  - id: BR4.3
    statement: Converting a sandbox is one step that also closes it.
    category: constraint
    applies_to: [SandboxSession]
    trigger: POST /sandboxes/{sandboxId}/draft
    logic: "Today's proposal path opens its own transaction and cannot join one. It is therefore split, additively and without changing its behaviour, into a part that runs inside a caller's transaction and the existing entry point that wraps it. U17 opens one organisation transaction, raises every proposal through the inside part (each with the call's Idempotency-Key plus the change's position, so keys are stable), and deletes the sandbox with its runs in the same transaction. Any refusal rolls everything back and leaves the sandbox as it was. A repeat of the call with the same Idempotency-Key is answered before the sandbox is looked up (BR1.2): the proposals already raised under those keys are returned, without the assessment, because the sandbox is gone."
    violation: none (constraint)
    source: [AC3.8.3, C1]
  - id: BR4.4
    statement: A sandbox is not turned into a proposal if the items it changes have moved on since it was made.
    category: constraint
    applies_to: [SandboxChange]
    trigger: POST /sandboxes/{sandboxId}/draft
    logic: IF any changed item's approved version is no longer its stored baseVersionId THEN refuse and keep the sandbox. The proposal path's own conflict check still applies.
    violation: "409 conflict naming the changed items; the person makes a new sandbox from the current text"
    source: [AC3.8.3, FR9.6]
```

## Summary

| Group | Rules | What they decide |
|---|---|---|
| Access and isolation | BR1.1 to BR1.4 | Contributor and above; creator only; one organisation; creator's own read access |
| Sandbox | BR2.1 to BR2.5 | Same limits as the live preview; base versions recorded; assessed once; no real change; 24 hours from last use |
| Scenarios | BR3.1 to BR3.7 | One process and prompt; process plus two links with sandbox text swapped in; bounded; cited and checked; unavailable is a normal answer; rate limit |
| Turn into a proposal | BR4.1 to BR4.4 | Reason required; same assessment carried; one step that closes the sandbox; stale base refused |
