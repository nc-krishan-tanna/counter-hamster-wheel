# Business Rules — u9-extraction

Upstream: US1.6, US1.7 (`inception/user-stories/stories.md`); FR6.1 to FR6.4, NFR1 (`inception/requirements-analysis/requirements.md`); C1, C3, C5 (`inception/contract-design/contract-summary.md`). Answers: `functional-design-questions.md` (Q1 to Q4, Follow-ups 1 and 2).

```yaml
rules:
  # BR1 Intake
  - id: BR1.1
    statement: Each new version of a source document is read once.
    category: constraint
    applies_to: [ExtractionRun]
    trigger: content.changed event
    logic: IF a run already exists for (sourceDocumentId, contentHash) THEN - done, gone or superseded, the event changes nothing; waiting, reading continues under BR1.4; failed, BR1.5 decides. ELSE a run is created as waiting, the document's newestContentHash is updated when this version is newer, and reading starts at once.
    violation: none (repeat deliveries are absorbed)
    source: [FR6.3, AC1.7.1]
  - id: BR1.2
    statement: Only passages not read before are sent to the model.
    category: calculation
    applies_to: [ExtractionRun, ReadPassage]
    trigger: run starts reading
    logic: IF a passage's hash (from U8's excerptIndex) is already a ReadPassage of this document THEN it is skipped; ELSE it is sent with up to one neighbouring passage each side as context only. A batch's passages are marked read, and the run's batchesDone moves on, in the same transaction that records that batch's statements, so a resumed run never repeats a completed batch.
    violation: none
    source: [FR6.3, AC1.7.2]
  - id: BR1.4
    statement: One document's versions are read one at a time, newest wins.
    category: constraint
    applies_to: [ExtractionRun, ExtractionDocument]
    trigger: a run starts reading
    logic: The run takes a row lock on its ExtractionDocument for each batch (and for the ReadPassage check and the fingerprint lookups inside it). IF another run of the same document is reading THEN this job defers 30 seconds without using an attempt. IF a newer version than this run's has been announced (newestContentHash differs) THEN this run ends superseded, releases its text and raises nothing; the newer run reads whatever is still unread. A job retry that overlaps its own earlier attempt meets the same lock.
    violation: none (the later job waits or ends superseded)
    source: [FR6.3, AC1.7.1, AC1.7.2]
  - id: BR1.5
    statement: An Admin retry of a failed run starts it again.
    category: policy
    applies_to: [ExtractionRun]
    trigger: a content.changed job whose run is failed and was created after the run ended
    logic: U8 publishes content.changed once per version, so a job for a failed run created after its finishedAt can only be U19's dead-letter retry (C3 retryDeadLetter re-sends the same payload as a new job). Such a job resets the run to waiting with attempts 0 and carries on from its last completed batch. IF the text is gone by then THEN the run ends gone.
    violation: none
    source: [AC1.6.4]
  - id: BR1.3
    statement: A version whose text is already gone ends without proposals.
    category: policy
    applies_to: [ExtractionRun]
    trigger: U8's version route answers gone
    logic: IF the text is gone THEN the run ends as gone, nothing is raised, and the event is counted in metrics.
    violation: none
    source: [FR6.1]

  # BR2 The model
  - id: BR2.1
    statement: Extraction uses only the model the organisation chose.
    category: policy
    applies_to: [ExtractionRun]
    trigger: each model call
    logic: Every call goes through U4's gateway task extract for the job's organisation. IF the organisation chose a self-run model THEN no content goes to a hosted model; U9 never names a provider.
    violation: none (the gateway owns provider choice)
    source: [FR6.4, AC1.6.3]
  - id: BR2.2
    statement: When the model is unavailable, content waits and nothing is lost.
    category: policy
    applies_to: [ExtractionRun, SourceDocumentVersion]
    trigger: the gateway answers unavailable (any reason, including not-configured)
    logic: The run stays waiting and the job is deferred without using an attempt, retried after 1, 2, 5, then every 15 minutes. While a run is waiting or reading, U8 keeps that version's text, however long - U8's source.purge-raw (7-day text purge) and source.retention (rawContentRetentionDays) sweeps both skip versions with a waiting or reading run; this is a change to U8's two sweep queries, built in U9. source.remove-content still removes the text and the run then ends gone, as intended (the Admin removed the source). Text is released only when the run ends.
    violation: none
    source: [AC1.6.4, Q4]
  - id: BR2.3
    statement: Admins are warned when content has waited more than a day.
    category: policy
    applies_to: [ExtractionRun]
    trigger: hourly check
    logic: IF the organisation's oldest waiting run is older than 24 hours THEN its Admins get one notice naming how much is waiting and the last reason, at most once a day, and the Settings AI section shows a banner until the queue drains.
    violation: none
    source: [AC1.6.4, Q4]
  - id: BR2.4
    statement: A reply that does not fit the expected shape is retried, then set aside.
    category: policy
    applies_to: [ExtractionRun]
    trigger: the gateway answers invalid-output
    logic: The run uses an attempt and retries the failed batch after 1 minute. After 3 attempts it ends as failed, the job goes to the dead-letter queue (Admins can retry it from U19's failed-jobs screen, BR1.5) and nothing more is raised; batches already done keep their proposals. The text is kept until the dead-lettered job is retried or discarded, or U8's ordinary purge removes it (a failed run does not hold the text).
    violation: run ends failed
    source: [FR6.1]
  - id: BR2.5
    statement: Text is released when reading is over.
    category: policy
    applies_to: [ExtractionRun]
    trigger: run ends done, gone or superseded
    logic: U9 calls U8's release route, so the discard policy can remove the text; the only text U9 keeps is the excerpts (max 1000 characters each).
    violation: none
    source: [FR6.2]

  # BR3 What counts
  - id: BR3.1
    statement: Confidence decides whether a statement is raised.
    category: policy
    applies_to: [Statement]
    trigger: model reply
    logic: The model labels each statement it finds as a rule, decision or process step with confidence high, medium or low. IF high THEN raise. IF medium THEN raise marked unsure. IF low THEN drop it (counted only; no excerpt kept). Chat that is none of these is not returned at all.
    violation: none
    source: [FR6.1, Q2]

  # BR4 Matching
  - id: BR4.1
    statement: Each statement is compared with existing items before anything is raised.
    category: calculation
    applies_to: [Statement]
    trigger: statement with confidence high or medium
    logic: Search terms for the statement (U14's search-terms task) run through U3's search as the extraction account, taking up to 8 candidate items. The extraction account is a Contributor, so U3's read rules decide what it can see; items a Contributor cannot read are never candidates and never sent to the model. Sending readable item text to the model is the same exposure as U14's answers and U5's assessments, under the model the organisation chose (BR2.1). The model then says one of - already-says (an approved item already states it), changes-item (it changes a named candidate), new-item (no candidate covers it). Candidates it found related become link suggestions (BR6.4).
    violation: none
    source: [FR6.1, AC1.6.1]
  - id: BR4.2
    statement: The same statement is recognised wherever it turns up, in any wording.
    category: calculation
    applies_to: [Statement]
    trigger: after matching
    logic: |
      Fingerprint: SHA-256 (hex) of the statement text after Unicode NFKC, lower case, every run of punctuation and white space turned into one space, trimmed. Equal fingerprints are the same statement, without a model call (a shortcut).
      Otherwise U9 fetches the extracted proposals near the statement - for changes-item, those whose target is the same item; for new-item, those that create an item - in states open, changes-requested, out-of-date or rejected, the 10 most recent - and the model says which one, if any, makes the same change. A rejected one counts only when no open one matches. When several rejected ones match, the most recently rejected is used.
      The target item is not part of the fingerprint, so a statement whose target the model chose differently still matches on wording.
    violation: none
    source: [FR6.3, AC1.7.3]

  # BR5 Repeats (the person's GitHub model)
  - id: BR5.1
    statement: A statement an approved item already says is a sighting, not a proposal.
    category: policy
    applies_to: [Statement, Sighting, ItemStrength]
    trigger: match is already-says
    logic: No proposal is raised. The item gains a Sighting for this source (once per source), and its "Seen in N places" count goes up. No review is needed; the item's content does not change.
    violation: none
    source: [AC1.7.1, AC1.7.3, Q3, Follow-up 1]
  - id: BR5.2
    statement: A statement matching a proposal still waiting for review joins it.
    category: policy
    applies_to: [Statement, Sighting, Proposal]
    trigger: BR4.2 matches an open, changes-requested or out-of-date extracted proposal
    logic: No new proposal. In one transaction, U9 locks the proposal row and checks its status. Still waiting - the proposal gains a Sighting with this source's title, link and excerpt, and its "Seen in N places" count goes up; its changes and revision are not touched, so approvals already given stand. Approved meanwhile - the statement is treated as already-says on the resulting item (BR5.1). Withdrawn meanwhile - it is treated as no match and raised as new (WF5).
    violation: none
    source: [AC1.7.3, Q3]
  - id: BR5.3
    statement: A rejected change is raised again after 2 new sightings.
    category: policy
    applies_to: [Statement, Sighting, Proposal]
    trigger: BR4.2 matches a rejected extracted proposal (and no open one)
    logic: The rejected proposal gains a Sighting marked afterRejection. IF it now has 2 afterRejection sightings from different sources THEN a new proposal is raised with the same change, every sighting's source and excerpt, and reRaisedFrom pointing at the rejected one; the reviewer sees the earlier rejection and its reason. That new proposal then follows BR5.1 to BR5.3 itself, so a second rejection needs 2 more new sightings.
    violation: none
    source: [Follow-up 2]
  - id: BR5.4
    statement: Within one document version, a statement found in several passages is raised once.
    category: constraint
    applies_to: [Statement]
    trigger: model reply
    logic: Statements with the same fingerprint in one run merge; the first passage gives the excerpt.
    violation: none
    source: [AC1.7.1]

  # BR6 The proposal
  - id: BR6.1
    statement: Extracted proposals go through the normal proposal checks.
    category: authorization
    applies_to: [Proposal]
    trigger: raising
    logic: The worker raises the proposal through U6's POST /proposals on the internal address as the organisation's extraction service account (Contributor), origin extraction. It reaches its reviewers' inboxes through U6's routing (BR2.2 of U6) and U7's notices.
    violation: U6's own validation errors; the run records the problem and the statement is marked failed
    source: [FR3.2, FR6.1, AC1.6.1]
  - id: BR6.2
    statement: Each source of an extracted proposal carries its excerpt and link.
    category: validation
    applies_to: [ProposalSourceExcerpt]
    trigger: raising and joining
    logic: Each source holds the document's title, its url and the passage the statement came from, cut to 1000 characters at a word boundary. Who may see title, url and excerpt follows U8 BR6.2 (Admins, and people who can see an item or proposal citing it); the proposal cites it, and its reviewers decide whether the item will.
    violation: none
    source: [FR6.2, AC1.6.2]
  - id: BR6.7
    statement: The internal extraction routes check that everything they are given belongs together.
    category: authorization
    applies_to: [ExtractionRun, Statement, Sighting, ExtractionMark]
    trigger: each call to /internal/extraction/*
    logic: |
      Only the worker credential on the internal address, with X-Organisation-Id; every read and write runs under that organisation's row-level security, so another organisation's ids are not found.
      A statement must belong to the named run, and the run to the named source document. A sighting's subject must exist in the organisation, be an extracted proposal (for subjectKind proposal) or an item, and be the subject WF2 matched for that statement. finish accepts only a reading run. On POST /proposals, unsure and reRaisedFrom are accepted only from the extraction service account, and reRaisedFrom must name a rejected proposal with origin extraction.
      Errors - 404 not-found (unknown or other organisation's id), 409 conflict (run not in the right state, statement or subject that does not belong), 422 validation-failed (bad body, unknown fields), 403 forbidden (unsure or reRaisedFrom from anyone else).
    violation: the call is refused with the error above
    source: [FR6.1]
  - id: BR6.3
    statement: A proposal is raised at most once per statement per version.
    category: constraint
    applies_to: [Proposal]
    trigger: raising
    logic: The idempotency key is sourceDocumentId:contentHash:fingerprint, so a retried job replays the same proposal instead of raising a second.
    violation: none (U6 replays the first)
    source: [FR6.3, AC1.7.1]
  - id: BR6.4
    statement: Up to 5 related items are suggested as links.
    category: calculation
    applies_to: [Proposal]
    trigger: raising
    logic: Candidates the model marks related (and not the target) are added as addLinks, at most 5, only items the extraction account can read.
    violation: none
    source: [FR6.1]
  - id: BR6.5
    statement: A new item is owned by the source's author when they are a member, otherwise reviewed by the Approvers and Admins pool.
    category: policy
    applies_to: [Proposal]
    trigger: match is new-item
    logic: IF the source document's author matches an active member's verified email (case-insensitive, exact) THEN that person is the proposed owner and so its reviewer; ELSE the proposal names no owner and U6 BR2.2 gives it the Approvers and Admins pool, who pick an owner when approving.
    violation: none
    source: [Q1, AC1.6.1]
  - id: BR6.6
    statement: Medium-confidence proposals are marked unsure.
    category: policy
    applies_to: [ExtractionMark]
    trigger: raising from a medium-confidence statement
    logic: unsure is true and shown in the inbox and on the proposal as "Unsure: the AI was not certain this is a rule".
    violation: none
    source: [Q2]

  # BR7 Strength
  - id: BR7.1
    statement: An item shows how many places it has been seen.
    category: calculation
    applies_to: [ItemStrength, Sighting]
    trigger: sighting added or removed
    logic: placesSeen is the number of distinct source documents with a Sighting on the item. Everyone who can see the item sees "Seen in N places". Each sighting's title, link and excerpt were never reviewed into the item, so they are shown only to Admins and the item's owners; an owner who wants a source on the item proposes it as a normal change.
    violation: none
    source: [Follow-up 1]
  - id: BR7.2
    statement: Items seen in more places rank a little higher.
    category: calculation
    applies_to: [ItemStrength]
    trigger: search and Ask ranking
    logic: The text-match score is multiplied by 1 + 0.1 × ln(1 + placesSeen), capped at 1.3, so strength breaks near-ties but never outranks a clearly better match.
    violation: none
    source: [Follow-up 1]
  - id: BR7.3
    statement: Removing a source removes its sightings.
    category: constraint
    applies_to: [Sighting, ReadPassage]
    trigger: U8 removes a source document's content
    logic: Its Sightings and ReadPassages go, and placesSeen drops. Excerpts already on proposals stay with the proposal's history, as U8's excerpt rule allows.
    violation: none
    source: [FR6.2]
  - id: BR7.4
    statement: Strength carries over when an extracted proposal is approved.
    category: policy
    applies_to: [Sighting, ItemStrength, Proposal]
    trigger: U6 applies an approved extracted proposal (same transaction)
    logic: Each of the proposal's own sources with a source document, and each Sighting on the proposal, becomes a Sighting on the resulting item (upsert on the unique key), and placesSeen is recomputed. U6's apply step calls U9's in-process hook; no new job.
    violation: none (the approval and the move commit together)
    source: [Follow-up 1, AC1.7.3]
  - id: BR7.5
    statement: Sightings on closed subjects stay as history and do not count.
    category: policy
    applies_to: [Sighting, ItemStrength]
    trigger: a proposal is withdrawn, or an item is archived
    logic: Sightings on a withdrawn proposal stay with its history and are never moved. An archived item keeps its sightings and count; archived items are not in search, so the boost has no effect until it is restored. Items are never deleted (U3), so there is no delete case.
    violation: none
    source: [Follow-up 1]

  # BR8 Timing
  - id: BR8.1
    statement: Reading starts as soon as content arrives.
    category: policy
    applies_to: [ExtractionRun]
    trigger: content.changed
    logic: |
      The job is picked up immediately. Passages go to the model in batches of up to 50, each batch raising its proposals as soon as it is done.
      Inside a batch, up to 4 statements are matched and acted on at once (WF2's search-terms and comparison calls), each with a 20-second budget per model call (U4's limit). A job yields after 4 minutes of work and queues itself to carry on from the next batch (batchesDone), so one large document does not hold a worker.
      Each raised proposal records seconds from changedAt to raised in the metric extraction_time_to_proposal_seconds. NFR1 (95% within 5 minutes) is measured on runs that were never deferred for the model being unavailable; outage time is reported apart (extraction_waiting_runs, BR2.3), since content cannot be read while the organisation's model is down.
    violation: none
    source: [NFR1, AC1.6.1]
```

## Rules summary

| ID | Rule | Source |
|---|---|---|
| BR1.1 | Each new version is read once | FR6.3, AC1.7.1 |
| BR1.2 | Only unread passages go to the model | AC1.7.2 |
| BR1.3 | Text already gone ends the run quietly | FR6.1 |
| BR1.4 | One document read at a time; newest version wins | AC1.7.1, AC1.7.2 |
| BR1.5 | An Admin retry restarts a failed run | AC1.6.4 |
| BR2.1 | Only the organisation's chosen model is used | FR6.4, AC1.6.3 |
| BR2.2 | Model down: wait, keep the text, lose nothing | AC1.6.4, Q4 |
| BR2.3 | Admins warned after 1 day of waiting | Q4 |
| BR2.4 | Bad replies retried 3 times, then dead-lettered | FR6.1 |
| BR2.5 | Text released when reading ends | FR6.2 |
| BR3.1 | High raises, medium raises "unsure", low dropped | Q2 |
| BR4.1 | Match against up to 8 readable items first | FR6.1 |
| BR4.2 | Same statement recognised by exact wording, or by the model among nearby proposals | AC1.7.3 |
| BR5.1 | Already approved: sighting on the item, no proposal | Q3, Follow-up 1 |
| BR5.2 | Open proposal: it gains the source | AC1.7.3 |
| BR5.3 | Rejected: re-raised after 2 new sightings | Follow-up 2 |
| BR5.4 | One statement per version, however often it repeats | AC1.7.1 |
| BR6.1 | Raised as the extraction account through U6 | FR6.1 |
| BR6.2 | Each source has title, link and excerpt | AC1.6.2 |
| BR6.3 | Idempotency key per statement per version | AC1.7.1 |
| BR6.4 | Up to 5 suggested links | FR6.1 |
| BR6.5 | New item owner: author if a member, else the pool | Q1 |
| BR6.6 | Medium confidence marked unsure | Q2 |
| BR6.7 | Internal routes check ownership and state | FR6.1 |
| BR7.1 | "Seen in N places" for all; sources and excerpts for Admins and owners | Follow-up 1 |
| BR7.2 | Small, capped ranking boost | Follow-up 1 |
| BR7.3 | Removing a source removes its sightings | FR6.2 |
| BR7.4 | Approval carries a proposal's sightings to the item | Follow-up 1 |
| BR7.5 | Withdrawn and archived keep sightings as history | Follow-up 1 |
| BR8.1 | Read at once, 4 statements at a time, yield after 4 minutes, measured | NFR1 |
