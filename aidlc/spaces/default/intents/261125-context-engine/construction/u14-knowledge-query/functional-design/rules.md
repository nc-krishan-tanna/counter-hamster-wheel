# Business Rules: U14 u14-knowledge-query

The decision logic of searching, answering, Ask conversations, gap offers, conversation retention and life summaries. Rule IDs are local to this Unit. Sources: `inception/requirements-analysis/requirements.md` (FR, NFR), `inception/user-stories/stories.md` (AC), `inception/units-generation/unit-of-work.md` (U14), `inception/domain-design/components.md` (KnowledgeQuery), `inception/contract-design/contract-summary.md` (C1, C2, C5, C7). Answers are `Q<n>` in `functional-design-questions.md`. Earlier units' rules still apply and are named here by what they say, not by number: U3's search scope (current versions of approved, unarchived items) and freshness rule, U6's rules on who may draft and that drafts are private, and U6's gap request rules (created only on acceptance; routed to Approvers as an unowned-item request).

```yaml
rules:
  # BR1 Who may ask, and what they see
  - id: BR1.1
    statement: Every search, answer, conversation and life summary runs as the caller, inside the caller's organisation, and returns only items the caller's role may read.
    category: authorization
    applies_to: [SearchResult, Answer, Conversation, LifeSummary]
    trigger: every U14 request
    logic: The organisation comes from the address and credential (C1), never from a parameter. Each candidate item passes U2's Access check (read) before it is searched, cited, sent to the AI model or summarised; IF denied THEN the item is left out as if it did not exist. A matched chat user acts with their account's role (C1, X-Acting-Chat-Identity).
    violation: "an item the caller may not read is silently absent; an unknown or other organisation's conversation or item is 404 not-found"
    source: [FR7.4, FR11.5, NFR14, AC4.1.3]
  - id: BR1.2
    statement: Answers, citations and summaries are built from approved knowledge only; the text of a pending proposal is never used or shown as fact.
    category: constraint
    applies_to: [Answer, Citation, LifeSummary]
    trigger: answer, conversation reply, life summary
    logic: Only current versions of active items (U3's search scope) and their approved history are given to the AI model. Pending proposals contribute only the pendingChange label (BR3.4).
    violation: none
    source: [FR7.2, FR8.1]
  - id: BR1.3
    statement: Questions, answers, conversation text and summaries never appear in logs, metrics or problem details.
    category: policy
    applies_to: [Conversation, ConversationMessage, Answer, LifeSummary]
    trigger: any U14 request or job
    logic: Logs and metrics carry ids, counts, statuses and timings only; prompts and model outputs are not logged (C5).
    violation: none
    source: [NFR6]

  # BR2 Search
  - id: BR2.1
    statement: A question's search words come from the light AI model first, and from the question itself when the model fails.
    category: policy
    applies_to: [SearchResult, Answer]
    trigger: answer, conversation question
    logic: Ask the AI gateway (task search-terms, light tier) to turn the question into search words. IF the result is unavailable, invalid or over its time budget THEN search the question's own words. Either way, run U3's text search (Q4). Plain search (GET /query/search) uses the typed words directly with no model call.
    violation: none
    source: [FR7.1, NFR2, NFR10]
  - id: BR2.2
    statement: Every search result carries its owners, sources, freshness, last review date and whether a change is pending.
    category: calculation
    applies_to: [SearchResult]
    trigger: search, answer
    logic: freshness is stale WHEN now is past lastReviewedAt plus the item's review period (U3's freshness rule), otherwise fresh. pendingChange is true WHEN the item has an open, changes-requested or out-of-date proposal the reader may see (U6 visibility).
    violation: none
    source: [FR7.1, FR7.2, FR8.3, AC4.5.3]
  - id: BR2.3
    statement: Search takes 1 to 500 characters and returns at most 50 results, best match first.
    category: validation
    applies_to: [SearchResult]
    trigger: GET /query/search
    logic: IF the text is empty or longer than 500 characters, or limit is outside 1 to 50, THEN refuse naming the field.
    violation: "422 validation-failed naming the field"
    source: [FR7.1, AC4.1.1]

  # BR3 Answers
  - id: BR3.1
    statement: A question is 1 to 2,000 characters.
    category: validation
    applies_to: [Answer, ConversationMessage]
    trigger: POST /query/answers, conversation message
    logic: IF the question is blank or over 2,000 characters THEN refuse.
    violation: "422 validation-failed naming question"
    source: [FR8.1]
  - id: BR3.2
    statement: An answer is written only from the top 8 readable items the search found.
    category: policy
    applies_to: [Answer]
    trigger: answer
    logic: Take the first 8 results that pass BR1.1; send their current approved title, content, why and owners to the AI gateway (task answer) with the question; the model must say whether they answer it and, if so, give the answer and the items it used.
    violation: none
    source: [FR7.1, FR8.1, AC4.1.1]
  - id: BR3.3
    statement: An answer cites only items it was given; any other citation is dropped and counted.
    category: constraint
    applies_to: [Citation, Answer]
    trigger: answer, impact message
    logic: Keep a citation only IF its itemId is one of the items sent; each kept citation shows the item's title, owners, sources and url and status approved; citationsDropped counts the rest. IF the model answers but keeps no citation THEN treat it as no-match (BR3.6).
    violation: none
    source: [FR7.2, FR8.1, AC4.1.1]
  - id: BR3.4
    statement: A cited item with a pending change is marked as not yet approved.
    category: calculation
    applies_to: [Citation]
    trigger: answer, impact message
    logic: Set pendingChange from BR2.2 on each citation; the answer text still uses the approved version only.
    violation: none
    source: [FR7.2, AC4.1.2]
  - id: BR3.5
    statement: A cited stale item shows when it was last reviewed; a fresh item shows no warning.
    category: calculation
    applies_to: [Citation, SearchResult]
    trigger: answer, search
    logic: IF freshness is stale THEN include freshness stale and lastReviewedAt on the citation, for web, chat and MCP alike; IF fresh THEN freshness fresh and no warning text.
    violation: none
    source: [FR8.3, AC4.5.1, AC4.5.2, AC4.5.3]
  - id: BR3.6
    statement: Nothing approved matches when search finds no readable item, or when the AI model judges that none of the found items answers the question.
    category: policy
    applies_to: [Answer]
    trigger: answer
    logic: IF no readable result THEN no-match without calling the answer model. IF results exist and the model reports they do not answer it, or keeps no citation (BR3.3), THEN no-match. IF the model is unavailable THEN BR3.7 applies, not no-match (Q1).
    violation: none
    source: [FR8.2, AC4.4.1]
  - id: BR3.7
    statement: When the AI model is unavailable or its output is invalid, the reply says it cannot answer right now and still returns the search results.
    category: policy
    applies_to: [Answer]
    trigger: answer, conversation question
    logic: Status unavailable, no answer text, results listed with their labels; IF there were no results at all THEN no-match (BR3.6) applies instead, since the search alone proves nothing matches.
    violation: none
    source: [NFR10, FR8.1]

  # BR4 Gap offers
  - id: BR4.1
    statement: A no-match reply offers to raise a gap and creates nothing by itself.
    category: policy
    applies_to: [Answer, ConversationMessage]
    trigger: no-match
    logic: Return gapOffer with the question. A gap exists only IF the person then accepts and the caller sends POST /gap-requests with an Idempotency-Key (U6's gap request rule); declining sends nothing.
    violation: none
    source: [FR8.2, AC4.4.1, AC4.4.3]

  # BR5 Ask conversations
  - id: BR5.1
    statement: Ask conversations are for signed-in people on the web; service accounts and chat users ask single questions.
    category: authorization
    applies_to: [Conversation]
    trigger: POST /conversations, conversation message
    logic: IF the caller is a service account or acts through X-Acting-Chat-Identity THEN refuse; Slack, Teams and MCP use POST /query/answers (Q2).
    violation: "403 forbidden"
    source: [FR9.7]
  - id: BR5.2
    statement: A conversation is private to the person who started it, including from Admins.
    category: authorization
    applies_to: [Conversation, ConversationMessage]
    trigger: any conversation request
    logic: IF the caller is not the conversation's userId THEN answer as if it does not exist.
    violation: "404 not-found"
    source: [NFR6]
  - id: BR5.3
    statement: Each message is read as a question or as a described change; a question is answered by BR3, a change gets its impact first.
    category: policy
    applies_to: [ConversationMessage]
    trigger: conversation message
    logic: The AI gateway (task answer) classifies the message using the conversation's last 10 messages as context. Question THEN BR3.1 to BR3.7 and BR4.1. Change THEN work out the draft input (task draft, 1 to 20 changes against readable items found by BR2.1) and ask U5 to assess it (subject draft, the person's role); reply with an impact message showing risk, reasons and affected items, and offer to draft it. IF the model is unavailable THEN reply unavailable with search results (BR3.7).
    violation: none
    source: [FR4.1, FR9.7]
  - id: BR5.4
    statement: A draft is made only when the person says yes to an impact message, once per impact message; the conversation never submits a proposal.
    category: policy
    applies_to: [ConversationMessage, Draft]
    trigger: create-draft or decline-draft action on an impact message
    logic: create-draft calls U6 to create the person's private draft from the message's proposedChange and replies draft-ready with the draftId; decline-draft replies draft-declined and creates nothing. IF the impact message already has a reply THEN refuse. Submitting is done by the person in the editor (U6, U19).
    violation: "409 conflict when the impact message already has a reply"
    source: [FR3.1, FR9.7]
  - id: BR5.5
    statement: Only Contributors and above can turn a described change into a draft; a Reader who describes a change is told they cannot propose.
    category: authorization
    applies_to: [ConversationMessage, Draft]
    trigger: change-description, create-draft
    logic: IF the person's role is Reader THEN reply not-allowed without assessing, and refuse create-draft (U6's rule on who may draft).
    violation: "403 forbidden on create-draft"
    source: [FR11.3]
  - id: BR5.6
    statement: A conversation holds at most 200 messages.
    category: constraint
    applies_to: [Conversation]
    trigger: conversation message
    logic: IF the conversation already has 200 messages THEN refuse and suggest starting a new one.
    violation: "409 conversation-full"
    source: [NFR4]

  # BR6 Retention
  - id: BR6.1
    statement: A conversation and any unsubmitted draft it created are deleted once the organisation's retention days have passed since its last message.
    category: policy
    applies_to: [Conversation, ConversationMessage, Draft]
    trigger: daily conversation.expire job; any read of a conversation
    logic: expiresAt is lastMessageAt plus conversationRetentionDays. A conversation past expiresAt reads as not found at once; the daily job deletes it, its messages, and each draft it created that still exists (a submitted draft is already gone: U6 removes it on submit). Deleting is idempotent.
    violation: "404 not-found for an expired conversation"
    source: [FR9.7, NFR6]
  - id: BR6.2
    statement: An Admin can set the retention to between 1 and 90 days; the default is 7, and a change applies to every existing conversation.
    category: validation
    applies_to: [AskSettings]
    trigger: PUT /settings/ask
    logic: IF the caller is not an Admin THEN refuse; IF days is outside 1 to 90 THEN refuse; record who changed it and when (Q3).
    violation: "403 forbidden; 422 validation-failed naming conversationRetentionDays"
    source: [NFR6]

  # BR7 Life summaries
  - id: BR7.1
    statement: A life summary has one entry for every change in the item's history, each naming who approved it, taken from the history record.
    category: calculation
    applies_to: [LifeSummary, SummaryEntry]
    trigger: GET /items/{itemId}/life-summary
    logic: Send the item's history (versions, reasons, approvals, confirmations, archive) to the AI gateway (task summarise) and ask for an overview plus one line per entry. approvedBy, dates and flags come from the history record, not the model. IF the model output misses an entry or names an unknown one THEN treat it as invalid (BR7.3). Up to 100 entries are summarised one by one; older ones are folded into the overview with their count.
    violation: none
    source: [FR9.5, AC3.6.1]
  - id: BR7.2
    statement: A life summary is always labelled as AI-generated.
    category: policy
    applies_to: [LifeSummary]
    trigger: life summary shown
    logic: The response carries aiGenerated true and generatedAt.
    violation: none
    source: [FR9.5, AC3.6.3]
  - id: BR7.3
    statement: When the AI model is unavailable or its output is invalid, the life summary says so and nothing else changes.
    category: policy
    applies_to: [LifeSummary]
    trigger: life summary requested
    logic: Return status unavailable with no summary text; nothing is stored; the full history stays readable from U3 (GET /items/{itemId}/versions).
    violation: none
    source: [FR9.5, AC3.6.2]
  - id: BR7.4
    statement: A stored life summary is reused until the item's history changes.
    category: policy
    applies_to: [LifeSummary]
    trigger: life summary requested
    logic: IF a stored summary's historyMark matches the item's latest version id, latest confirmation time and status THEN return it; otherwise build a new one and replace it.
    violation: none
    source: [FR9.5, NFR2]
```

## Summary

| Group | Rules | What they decide |
|---|---|---|
| Access | BR1.1 to BR1.3 | Caller's role and organisation on every item; approved knowledge only; nothing logged |
| Search | BR2.1 to BR2.3 | AI search words with fallback (Q4); labels on every result; limits |
| Answers | BR3.1 to BR3.7 | Top 8 items; citations only from them; pending and stale labels; no-match (Q1); AI unavailable |
| Gap offers | BR4.1 | Offer only; U6 creates the gap on acceptance |
| Conversations | BR5.1 to BR5.6 | Web only (Q2); private; question or change; impact then draft on yes; Readers cannot draft |
| Retention | BR6.1 to BR6.2 | Deleted after the retention days; Admin sets 1 to 90, default 7 (Q3) |
| Life summaries | BR7.1 to BR7.4 | One entry per change with approvers from the record; AI label; unavailable; reuse until history changes |
