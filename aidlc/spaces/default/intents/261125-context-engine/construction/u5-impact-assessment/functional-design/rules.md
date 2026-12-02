# Business Rules — U5 impact assessment

The decision logic of impact assessment: what a change affects, which items the contradiction check compares, how the risk level is worked out, when a proposal is assessed, and what happens when the AI model is unavailable. Rule IDs are local to this Unit; review-01 findings are fixed in BR2.1, BR2.3, BR2.5, BR2.6, BR3.3, BR3.5, BR4.1, BR4.4 and BR5.2. Answers are `Q<n>` in `functional-design-questions.md`; `summary` is its confirmed summary.

```yaml
rules:
  # BR1 Blast radius
  - id: BR1.1
    statement: Directly affected items are every item the change touches or that has a live link to it, plus items being linked or unlinked.
    category: calculation
    applies_to: [Assessment]
    trigger: assess
    logic: Read U3 neighbours at depth 1 for the changed items; add the items named in the change's links; remove the changed items themselves. Only unarchived items of the current organisation count.
    violation: none (calculation)
    source: [FR4.1]
  - id: BR1.2
    statement: Items one link further are the neighbours of the directly affected items that are not already listed.
    category: calculation
    applies_to: [Assessment]
    trigger: assess
    logic: Read U3 neighbours at depth 2; remove directly affected and changed items.
    violation: none (calculation)
    source: [FR4.1]
  - id: BR1.3
    statement: A new item has no links of its own yet, so only the items it would link to are directly affected.
    category: calculation
    applies_to: [ProposedChange]
    trigger: assess with action create
    logic: IF the change creates an item THEN directly affected = its links; one further = their neighbours.
    violation: none (calculation)
    source: [FR4.1]

  # BR2 Contradiction check
  - id: BR2.1
    statement: The change is compared with the directly affected items, the items one link further, and up to 20 approved items found by searching; never with the changed items themselves.
    category: policy
    applies_to: [Assessment, Contradiction]
    trigger: assess
    logic: "Search text = the change's title plus the first 500 characters of its content; a change with neither (archive, link, unlink) runs no search. Same type first = U3 search filtered to the change's type, then unfiltered, until 20 results. Candidates = BR1.1 and BR1.2 items plus the search results, with the changed item ids and duplicates removed before the cap of 20 search results is applied. IF there are no candidates THEN no AI call is made and the result is complete with no contradictions."
    violation: none (policy)
    source: [FR4.3, Q2]
  - id: BR2.5
    statement: What is sent to the model is bounded so the call fits the 30-second budget.
    category: constraint
    applies_to: [Contradiction]
    trigger: before the AI call
    logic: "At most 50 candidates, taken in this order: directly affected, one link further, search results (each group in U3's returned order). Each candidate is sent as its id, type, title and the first 2,000 characters of its content; the change is sent the same way. Candidates beyond 50 are left out and the reasons say how many were not checked."
    violation: none (constraint)
    source: [FR4.3, C5]
  - id: BR2.6
    statement: U5 reads and searches with the access of the person or agent who made the change, so an assessment never names an item its proposer could not see.
    category: authorization
    applies_to: [AssessmentRequest, Contradiction]
    trigger: assess
    logic: "The request carries the proposer's role (for a background re-assessment, the role recorded on the proposal). Every U3 read and search uses that role. Explanations may only quote the change and items from the candidate set; approvers (Approver or Admin) see at least what the proposer sees."
    violation: none (items outside the role are never read)
    source: [NFR6, FR11]
  - id: BR2.2
    statement: The comparison is one AI call with the contradiction task; a contradiction is kept only if it names an item that was sent.
    category: validation
    applies_to: [Contradiction]
    trigger: the gateway returns ok
    logic: Call C5 complete with task contradiction and an output schema of itemId and explanation. Drop any entry whose itemId was not among the candidates.
    violation: the entry is dropped and the drop is counted in a metric
    source: [FR4.3]
  - id: BR2.3
    statement: Invalid model output gives the unavailable result now, but is retried as a counted attempt, not deferred forever.
    category: policy
    applies_to: [Assessment]
    trigger: the gateway returns invalid-output
    logic: Apply BR5.1. A background retry after invalid-output counts as an attempt under the job's normal retry limit, and the job goes to dead letters when the limit is reached (C3); only unavailable defers without counting.
    violation: none (policy)
    source: [FR4.3]
  - id: BR2.4
    statement: Content sent to the model and the model's explanation are never logged.
    category: constraint
    applies_to: [Contradiction]
    trigger: assess
    logic: Logs and metrics carry ids and counts only.
    violation: a test with a marker string fails
    source: [NFR6]

  # BR3 Risk level
  - id: BR3.1
    statement: The risk level starts at Low and each rule that applies raises it and adds one reason; the highest level reached wins.
    category: calculation
    applies_to: [Assessment]
    trigger: assess with status complete
    logic: Evaluate BR3.2 to BR3.4; level = highest; reasons = one per rule that applied, in plain words naming the number or type.
    violation: none (calculation)
    source: [FR4.2, Q1]
  - id: BR3.2
    statement: The number of affected items raises the level.
    category: calculation
    applies_to: [Assessment, RiskSettings]
    trigger: assess
    logic: n = directly affected + one further. IF n >= highAffectedCount THEN High; ELSE IF n >= mediumAffectedCount THEN Medium.
    violation: none (calculation)
    source: [FR4.2, Q1]
  - id: BR3.3
    statement: The type of item changed raises the level.
    category: calculation
    applies_to: [Assessment, RiskSettings]
    trigger: assess
    logic: "Read each changed item with U3 getItems (type and approvalRule). IF a changed item is itself a context with its own approval rule set THEN High (a rule inherited from a higher context does not count, because changing the item does not change that rule); ELSE IF its type is in mediumTypes, or the change archives an item that has live links THEN Medium."
    violation: none (calculation)
    source: [FR4.2, FR1.5, Q1]
  - id: BR3.4
    statement: A contradiction makes the level at least Medium, and High when the contradicted item's type is in highContradictionTypes; no setting can lower this.
    category: calculation
    applies_to: [Assessment, RiskSettings]
    trigger: one or more contradictions kept
    logic: IF any contradiction THEN at least Medium; IF any contradicted item's type is in highContradictionTypes THEN High.
    violation: none (calculation)
    source: [FR4.2, FR4.3, AC2.10.1, Q1]
  - id: BR3.5
    statement: Only an Admin of the organisation can change its risk settings; the thresholds and types are validated when saved.
    category: authorization
    applies_to: [RiskSettings]
    trigger: save risk settings
    logic: "IF the caller is not an Admin THEN refuse. IF highAffectedCount <= mediumAffectedCount, a count is below 1, or a typeKey is not an active type THEN refuse naming the field. Each save is recorded in the organisation's audit log with who, when, and the old and new values. Concurrent saves: last write wins, and both are in the audit log."
    violation: '"forbidden" or "validation-failed" naming the field'
    source: [FR12, Q1]

  # BR4 When an assessment is made
  - id: BR4.1
    statement: A proposal is assessed when it is raised, when it is edited, and when it is marked out of date; the stored assessment is always the one for the proposal's latest revision.
    category: policy
    applies_to: [Assessment]
    trigger: U6 raises, edits or marks a proposal out of date
    logic: "U6 owns the proposal's revision number, raised by one on each of these events, and passes it in the request; U5 copies it into the result as subjectRevision. U6 stores a result only if its subjectRevision equals the proposal's current revision, in one compare-and-replace on the proposal row; any other result is discarded."
    violation: none (policy)
    source: [FR4.1, FR4.2, Q3]
  - id: BR4.2
    statement: Draft previews and sandbox assessments are returned and never stored.
    category: constraint
    applies_to: [Assessment]
    trigger: assess with subject draft or sandbox
    logic: Return the result; write nothing.
    violation: none (constraint)
    source: [FR4.4, Q3]
  - id: BR4.4
    statement: The live preview is for Contributors and above and is rate-limited per organisation.
    category: authorization
    applies_to: [AssessmentRequest]
    trigger: POST /assessments
    logic: "IF the caller's role is below Contributor THEN refuse. IF the organisation has made 30 preview calls in the last minute THEN refuse with Retry-After."
    violation: '"forbidden"; "rate-limited" (429) with Retry-After'
    source: [FR4.4, C1]
  - id: BR4.3
    statement: The same assessment is used for proposals, drafts and the sandbox.
    category: policy
    applies_to: [AssessmentRequest]
    trigger: assess
    logic: One code path for every subject; only storage differs (BR4.2).
    violation: none (policy)
    source: [FR4.4]

  # BR5 AI model unavailable
  - id: BR5.1
    statement: When the model is unavailable, the result lists only the directly affected items, has no risk level, and has status contradiction-check-unavailable, shown as "assessment unavailable".
    category: policy
    applies_to: [Assessment]
    trigger: the gateway returns unavailable or invalid-output
    logic: status = contradiction-check-unavailable; directlyAffected from BR1.1; oneLinkFurther, reasons and contradictions empty; riskLevel empty.
    violation: none (policy)
    source: [FR4, AC2.9.3, Q4]
  - id: BR5.2
    statement: An unavailable proposal assessment is retried in the background by U6 until it completes, and the full assessment then replaces it.
    category: policy
    applies_to: [Assessment]
    trigger: BR5.1 for subject proposal
    logic: "U6 enqueues and handles the re-assessment job (C3); U5 only returns results and never reads proposals. On unavailable the job defers, backing off up to 5 minutes and repeating, uncounted (C3 ai_unavailable); on invalid-output see BR2.3. The job stops when the proposal is decided, withdrawn, or its revision has moved on (BR4.1)."
    violation: none (policy)
    source: [Q4, C3]
  - id: BR5.3
    statement: Drafts and the sandbox are not retried; the caller asks again.
    category: policy
    applies_to: [Assessment]
    trigger: BR5.1 for subject draft or sandbox
    logic: Return the unavailable result; enqueue nothing.
    violation: none (policy)
    source: [Q4]

  # BR6 Organisations
  - id: BR6.1
    statement: Every read, search, model call and setting used by an assessment belongs to the request's organisation.
    category: constraint
    applies_to: [AssessmentRequest, RiskSettings, Contradiction]
    trigger: assess
    logic: The organisation comes from the request, never from the input; an item id from another organisation is treated as not found and leaves the result.
    violation: none (the item is not found)
    source: [FR14.1, NFR14]
```

## Summary

| Group | Rules | In short |
|---|---|---|
| Blast radius | BR1.1 to BR1.3 | Direct links, then one further link, through U3 |
| Contradiction check | BR2.1 to BR2.6 | Linked items plus up to 20 found by search, never the changed item; at most 50 candidates; read with the proposer's access; nothing logged |
| Risk level | BR3.1 to BR3.5 | Fixed rules with Admin-set thresholds and types; a contradiction is always at least Medium |
| When | BR4.1 to BR4.4 | Raised, edited, out of date, keyed by the proposal revision; previews and sandbox never stored; previews Contributor and up, 30 a minute |
| AI unavailable | BR5.1 to BR5.3 | Direct items and "assessment unavailable"; proposals retried in the background by U6 |
| Organisations | BR6.1 | Everything stays in the request's organisation |
