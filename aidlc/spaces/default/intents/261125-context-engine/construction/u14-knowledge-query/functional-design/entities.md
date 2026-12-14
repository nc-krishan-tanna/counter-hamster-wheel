# Entities: U14 u14-knowledge-query

The data U14 owns, from the unit definition in `inception/units-generation/unit-of-work.md` (U14), the stories mapped to it in `inception/units-generation/unit-of-work-story-map.md` (US3.6, US4.1, US4.4, US4.5, detailed in `inception/user-stories/stories.md`), the requirements in `inception/requirements-analysis/requirements.md` (FR7.1, FR7.2, FR8.1 to FR8.3, FR9.5, FR11.5, NFR2, NFR6, NFR14), the KnowledgeQuery building block in `inception/domain-design/components.md`, and contracts C1, C2, C5 and C7 in `inception/contract-design/contract-summary.md`. Answers are `Q<n>` in `functional-design-questions.md`.

Items, versions, links, history and search rows are U3's; drafts and gap requests are U6's; assessments are U5's; users, roles and the access check are U2's. U14 reads them only through their module interfaces (C7). Single answers (search, `POST /query/answers`) are computed and returned, never stored (NFR6).

```yaml
entities:
  - name: Conversation
    description: One person's Ask thread on the web Ask screen (Q2). Private to its creator. New.
    kind: entity
    identifier: conversationId
    attributes:
      - { name: conversationId, type: uuid, required: true, unique: true }
      - { name: organisationId, type: uuid, required: true, references: Organisation }
      - { name: userId, type: text, required: true, references: User, description: "The person who started it; a person, never a service account (Q2)" }
      - { name: title, type: text, required: false, max: 120, description: "The first question, cut to 120 characters; shown in the person's list" }
      - { name: createdAt, type: timestamp, required: true }
      - { name: lastMessageAt, type: timestamp, required: true }
    derived:
      - { name: expiresAt, logic: "lastMessageAt plus the organisation's conversationRetentionDays (AskSettings), worked out when read or swept, so a changed setting applies to every conversation (Q3)" }
    constraints:
      - "Row-level security on organisationId (NFR14)"
      - "At most 200 messages; the 201st is refused (BR5.6)"
    relationships:
      - { to: ConversationMessage, cardinality: one-to-many, direction: Conversation contains messages }

  - name: ConversationMessage
    description: One turn in a conversation, by the person or by the engine. New.
    kind: entity
    identifier: messageId
    attributes:
      - { name: messageId, type: uuid, required: true, unique: true }
      - { name: conversationId, type: uuid, required: true, references: Conversation }
      - { name: organisationId, type: uuid, required: true, references: Organisation }
      - { name: position, type: integer, required: true, min: 1, description: "Order within the conversation" }
      - { name: author, type: enum, required: true, allowed: [person, engine] }
      - { name: kind, type: enum, required: true, allowed: [question, change-description, answer, no-match, unavailable, impact, draft-ready, not-allowed, draft-declined] }
      - { name: text, type: text, required: true, max: 2000, description: "The person's words (1 to 2,000 characters), or the engine's reply" }
      - { name: citations, type: json, required: false, description: "Citation[] on answer and impact messages" }
      - { name: citationsDropped, type: integer, required: false, min: 0 }
      - { name: results, type: json, required: false, description: "SearchResult[] shown with an unavailable reply, so the person can still read the knowledge (BR3.7)" }
      - { name: gapOffer, type: json, required: false, description: "{ question } on a no-match reply (BR4.1)" }
      - { name: proposedChange, type: json, required: false, description: "On an impact message: the draft input the AI worked out (kind, itemId?, changes, reason), 1 to 20 changes" }
      - { name: assessment, type: json, required: false, description: "On an impact message: U5's risk level, reasons and affected items, as returned" }
      - { name: draftId, type: uuid, required: false, references: Draft, description: "On a draft-ready message: the U6 draft made from the impact message before it" }
      - { name: respondsTo, type: uuid, required: false, references: ConversationMessage, description: "On a draft-ready or draft-declined message: the impact message it answers" }
      - { name: createdAt, type: timestamp, required: true }
    constraints:
      - "Unique (conversationId, position)"
      - "An impact message has at most one draft-ready or draft-declined reply (BR5.4)"
      - "Row-level security on organisationId (NFR14)"

  - name: AskSettings
    description: The organisation's Ask settings; one row per organisation. Defaults apply when no row is saved (Q3). New.
    kind: entity
    identifier: organisationId
    attributes:
      - { name: organisationId, type: uuid, required: true, unique: true, references: Organisation }
      - { name: conversationRetentionDays, type: integer, required: true, default: 7, min: 1, max: 90 }
      - { name: updatedBy, type: text, required: false, references: User }
      - { name: updatedAt, type: timestamp, required: false }

  - name: LifeSummary
    description: The stored AI summary of an item's life, reused until the item's history changes (FR9.5). Built from history every reader of the item may see, so it is shared by the organisation's readers. New.
    kind: entity
    identifier: [organisationId, itemId]
    attributes:
      - { name: organisationId, type: uuid, required: true, references: Organisation }
      - { name: itemId, type: uuid, required: true, references: Item }
      - { name: historyMark, type: text, required: true, description: "The latest version id, the latest confirmation time and the item status the summary was built from; any change makes the summary out of date (BR7.4)" }
      - { name: overview, type: text, required: true, max: 1500 }
      - { name: entries, type: json, required: true, description: "One SummaryEntry per change, oldest first" }
      - { name: generatedAt, type: timestamp, required: true }
    constraints:
      - "Row-level security on organisationId (NFR14)"

value_objects:
  - name: SearchResult
    description: One search hit with its labels (FR7.1, FR7.2, FR8.3)
    attributes:
      - { name: itemId, type: uuid }
      - { name: title, type: text }
      - { name: type, type: text }
      - { name: owners, type: "list of { kind, refId, name }" }
      - { name: sources, type: "list of Source (U3)" }
      - { name: freshness, type: enum, allowed: [fresh, stale] }
      - { name: lastReviewedAt, type: timestamp, required: false }
      - { name: pendingChange, type: boolean, description: "True when the item has an open proposal the reader may see" }
      - { name: url, type: text, description: "The item page in the web app" }

  - name: Citation
    description: One item an answer, impact message or life summary rests on. Same shape U17 uses, with the status always approved in U14 (BR3.3).
    attributes:
      - { name: itemId, type: uuid }
      - { name: title, type: text }
      - { name: status, type: enum, allowed: [approved] }
      - { name: owners, type: "list of { kind, refId, name }" }
      - { name: sources, type: "list of Source (U3)" }
      - { name: freshness, type: enum, allowed: [fresh, stale] }
      - { name: lastReviewedAt, type: timestamp, required: false }
      - { name: pendingChange, type: boolean }
      - { name: url, type: text }

  - name: Answer
    description: The result of one question; returned, never stored except as conversation messages.
    attributes:
      - { name: status, type: enum, allowed: [answered, no-match, unavailable] }
      - { name: answer, type: text, required: false, description: "Present when answered" }
      - { name: citations, type: "Citation[]" }
      - { name: citationsDropped, type: integer, min: 0 }
      - { name: results, type: "SearchResult[]", description: "The searched items, always returned; the only content when unavailable" }
      - { name: gapOffer, type: "{ question }", required: false, description: "Present when no-match" }
      - { name: aiGenerated, type: boolean, description: "True when answer text came from the AI model" }

  - name: SummaryEntry
    description: One change in an item's life
    attributes:
      - { name: versionNumber, type: integer, description: "Or null for a confirmation or archive entry" }
      - { name: kind, type: enum, allowed: [created, changed, confirmed, archived, owners-changed] }
      - { name: text, type: text, max: 300, description: "The AI's one-line description of the change" }
      - { name: approvedBy, type: "list of { refId, name }", description: "Copied from the history record, never from the AI (BR7.1)" }
      - { name: at, type: timestamp }
      - { name: flags, type: "list of text", description: "self-approved, override, and the other history flags as recorded" }
```

## Summary

| Entity | Kind | Purpose |
|---|---|---|
| Conversation | entity | A person's private Ask thread on the web (Q2), kept for the organisation's retention days after the last message (Q3) |
| ConversationMessage | entity | One question, change description or engine reply, with citations, impact or the draft it produced |
| AskSettings | entity | Retention days, 1 to 90, default 7, Admin-editable (Q3) |
| LifeSummary | entity | Stored AI life summary, rebuilt when the item's history moves on |
| SearchResult, Citation, Answer, SummaryEntry | value objects | Shapes returned to MCP, chat and web; Answer is never stored on its own |

Not owned here: Draft and GapRequest (U6), Assessment (U5), Item, ItemVersion, Link and the search index (U3), User, ServiceAccount and the access check (U2).
