# Functional Specification: U14 u14-knowledge-query

U14 is the one answering brain every channel shares (`inception/domain-design/components.md`, KnowledgeQuery): role-checked search, answers from approved knowledge with citations, pending and stale labels, web Ask conversations with impact and drafts, AI life summaries, gap offers and conversation retention (`inception/units-generation/unit-of-work.md`, U14). It runs inside the `api` container and serves MCP (U15), the chat bot (U16) and the web (U18) through contract C1 (`inception/contract-design/contract-summary.md`).

This file is the source of truth for U14's workflows and state transitions. `entities.md` is the source of truth for data and `rules.md` for decisions; the diagram and rules table below are derived views.

## Stories implemented

From `inception/user-stories/stories.md`, as mapped in `inception/units-generation/unit-of-work-story-map.md`:

| Story | U14's part | Shared with |
|---|---|---|
| US3.6 Summarise an item's life | The life summary and its AI label and unavailable state (WF5) | U18 shows it on the item page |
| US4.1 An AI agent reads organisational context | Search and answers with owners, sources, pending and stale labels, role-limited (WF1, WF2) | U1 first read tool; U15 wraps it as MCP tools |
| US4.4 Raise a gap when nothing matches | The no-match decision and the gap offer (WF2, BR3.6, BR4.1) | U6 creates the gap on acceptance; U16 shows the offer in chat |
| US4.5 Know when an answer is stale | Stale label with last review date on every citation and result (BR2.2, BR3.5) | U15, U16, U18 display it |

Requirements served (`inception/requirements-analysis/requirements.md`): FR7.1, FR7.2, FR7.4, FR8.1 to FR8.3, FR9.5, FR11.5, NFR2, NFR6, NFR10, NFR14.

## Decisions from the questions

| Q | Decision |
|---|---|
| Q1 | "Nothing matches" means no readable search result, or the AI judges that none of the found items answers the question; with the AI down, only "no results" counts |
| Q2 | Ask conversations (describe a change, see impact, make a draft) are on the web Ask screen only; Slack, Teams and MCP ask single questions |
| Q3 | Conversations and their unsubmitted drafts are kept 7 days after the last message by default; an Admin can set 1 to 90 days |
| Q4 | The light AI model turns a question into search words before U3's text search; if it fails, the question's own words are searched |

## Workflows

### WF1 Search (`GET /v1/query/search`)

1. Check the text (1 to 500 characters) and limit (1 to 50) (BR2.3).
2. Run U3's text search on the typed words, inside the caller's organisation (BR1.1). No model call.
3. Drop any item the caller's role may not read (BR1.1).
4. Label each result: owners with names, sources, freshness and last review date, pendingChange, url (BR2.2).
5. Return `{ results }`, best match first.

### WF2 Answer (`POST /v1/query/answers`, MCP `ask`, chat)

1. Check the question (BR3.1).
2. Ask the AI gateway for search words (task `search-terms`, light tier). On unavailable, invalid output or over budget, use the question's own words (BR2.1).
3. Search as WF1 steps 2 to 4, and keep the first 8 readable results (BR3.2).
4. If there are none: return `no-match` with `gapOffer { question }` and the empty results (BR3.6, BR4.1). Stop.
5. Send the question and those items' approved text and owners to the AI gateway (task `answer`). The model returns whether the items answer the question, the answer, and the items it used.
6. If the model is unavailable or its output invalid: return `unavailable` with the results (BR3.7). Stop.
7. If the model says the items do not answer it: return `no-match` with `gapOffer` and the results (BR3.6, BR4.1). Stop.
8. Keep only citations among the items sent; count the rest as dropped (BR3.3). If none is kept, go to step 7.
9. Label each citation with owners, sources, freshness, last review date and pendingChange (BR3.4, BR3.5).
10. Return `answered` with the answer text, `aiGenerated: true`, citations, citationsDropped and the results.

Nothing in this workflow is stored or logged (BR1.3). The answer text uses approved versions only (BR1.2).

### WF3 Conversation question (`POST /v1/conversations/{id}/messages` with `{ text }`)

1. The caller must be a person (not a service account or chat user) and the conversation's creator, and the conversation must not be past `expiresAt` (BR5.1, BR5.2, BR6.1). Check the text (BR3.1) and the 200-message limit (BR5.6).
2. Store the person's message.
3. Ask the AI gateway (task `answer`) whether the message is a question or a described change, with the last 10 messages as context (BR5.3). If unavailable: run WF2 steps 2 to 4 for the search results and reply `unavailable` with them (BR3.7).
4. A question runs WF2 steps 2 to 10 (with the last 10 messages as context for the answer) and stores the reply as `answer`, `no-match` (with `gapOffer`) or `unavailable`.
5. A described change runs WF4.
6. Update `lastMessageAt` and return the engine's reply.

### WF4 Described change to draft

1. If the person is a Reader: reply `not-allowed` ("you need a Contributor role to propose changes"); assess nothing (BR5.5). Stop.
2. Find the items the change is about (WF2 steps 2 to 3).
3. Ask the AI gateway (task `draft`) for the draft input: kind, itemId when changing an existing item, 1 to 20 changes and a reason, using only readable items found. If unavailable or invalid: reply `unavailable` with the results. Stop.
4. Ask U5 to assess it (`assess`, subject `draft`, the person's role). If U5 returns `contradiction-check-unavailable`, show what it did return.
5. Reply `impact` with the risk level, reasons, affected items (as citations) and the proposed change, offering **Create draft** or **No thanks**.
6. On `{ action: create-draft, respondsTo: <impact messageId> }`: refuse if that impact message already has a reply (BR5.4) or the person is a Reader (BR5.5); otherwise ask U6 to create the person's private draft from `proposedChange` and reply `draft-ready` with the draftId. The web's **Review draft** opens the editor (U19), where the person submits.
7. On `{ action: decline-draft, respondsTo }`: reply `draft-declined`; nothing is created.

### WF5 Life summary (`GET /v1/items/{itemId}/life-summary`)

1. Check the caller may read the item; an unknown, other-organisation or unreadable item is `404` (BR1.1).
2. Read the item's history mark: latest version id, latest confirmation time, status (BR7.4).
3. If a stored summary has the same mark, return it (`status: ok`).
4. Otherwise read the full history from U3 (versions with reasons, approvals and flags; confirmations; archive). Send up to the latest 100 entries one by one and the count of older ones to the AI gateway (task `summarise`).
5. If unavailable or invalid (an entry missing or unknown, BR7.1): return `status: unavailable`; store nothing (BR7.3). The web keeps showing the full history.
6. Build the entries: the model's line for each, with approvedBy, dates and flags taken from the history record (BR7.1). Store it with the mark, replacing any older one.
7. Return `status: ok`, overview, entries, `aiGenerated: true`, generatedAt (BR7.2).

### WF6 Conversation expiry (job `conversation.expire`, daily)

1. For each active organisation (C3, run per organisation with its own `X-Organisation-Id`), read the retention days (default 7) (BR6.2).
2. Find conversations whose `lastMessageAt` plus that many days is in the past.
3. For each, ask U6 to discard each draft its `draft-ready` messages name, if the draft still exists (a submitted draft is already gone), then delete the conversation and its messages, in one transaction (BR6.1).
4. Repeating the job changes nothing more (idempotency key `<organisationId>:<UTC date>`).

### WF7 Ask settings (`GET`/`PUT /v1/settings/ask`)

1. Admins only (BR6.2). `GET` returns the saved row or the defaults.
2. `PUT { conversationRetentionDays }` checks 1 to 90, saves it with who and when, and applies at once to every conversation's `expiresAt`.

## State transitions

### Conversation

| From | Event | To |
|---|---|---|
| (none) | person creates it (`POST /conversations`) | active |
| active | message added | active (lastMessageAt moves) |
| active | lastMessageAt plus retention days passes | expired (reads as not found) |
| expired | daily job | deleted with its messages and unsubmitted drafts |
| active | person deletes it (`DELETE /conversations/{id}`) | deleted with its messages and unsubmitted drafts |

### A described change inside a conversation

```mermaid
stateDiagram-v2
    [*] --> described
    described --> notAllowed: person is a Reader
    described --> unavailable: AI model down or invalid output
    described --> impactShown: draft input worked out and assessed
    impactShown --> draftReady: person picks Create draft
    impactShown --> declined: person picks No thanks
    draftReady --> [*]
    declined --> [*]
    notAllowed --> [*]
    unavailable --> [*]
```

<!-- Text fallback: A described change starts as described. A Reader gets not-allowed. If the AI model is down it ends as unavailable. Otherwise its impact is shown; the person then picks Create draft (draft-ready) or No thanks (declined). Each impact message gets at most one of those replies. -->

## Entity relationships (derived from `entities.md`)

```mermaid
erDiagram
    CONVERSATION ||--o{ CONVERSATION_MESSAGE : contains
    CONVERSATION_MESSAGE }o--o| DRAFT : "draft-ready names"
    CONVERSATION_MESSAGE }o--o{ ITEM : cites
    LIFE_SUMMARY }o--|| ITEM : summarises
    ASK_SETTINGS ||--|| ORGANISATION : "belongs to"
    CONVERSATION }o--|| ORGANISATION : "belongs to"
```

<!-- Text fallback: A conversation contains many messages. A draft-ready message names at most one U6 draft. Answer and impact messages cite items. A life summary summarises one item. Ask settings and conversations belong to an organisation. -->

## Rules summary (derived from `rules.md`)

| Rules | What they decide |
|---|---|
| BR1.1 to BR1.3 | Role and organisation on every item; approved knowledge only; nothing logged |
| BR2.1 to BR2.3 | AI search words with fallback; labels on every result; search limits |
| BR3.1 to BR3.7 | Question length; top 8 items; citations only from them; pending and stale labels; no-match; AI unavailable |
| BR4.1 | Gap offer only; U6 creates the gap on acceptance |
| BR5.1 to BR5.6 | Web-only, private conversations; question or change; impact then draft on yes; Readers cannot draft; 200 messages |
| BR6.1 to BR6.2 | Retention days 1 to 90, default 7; expiry deletes conversation and unsubmitted drafts |
| BR7.1 to BR7.4 | Life summary entries with approvers from the record; AI label; unavailable; reuse until history changes |

## Integration points

| With | How | What crosses |
|---|---|---|
| U3 KnowledgeGraphReader (C7) | in-process | `search`, `getItems`, item history and confirmations, freshness |
| U2 Access (C7) | in-process | organisation of the request; `check(principal, read, item)`; chat identity resolution is already done by the C1 pipeline |
| U4 AIGateway (C5) | in-process | tasks `search-terms` (new), `answer`, `draft`, `summarise`; `unavailable` is a normal result |
| U5 ImpactAssessment (C7) | in-process | `assess` with subject `draft` and the person's role |
| U6 drafts and proposals (C7) | in-process | create a person's draft; discard a draft (new); pending proposals visible to the reader |
| U15, U16, U18 | C1 HTTP (C2 for MCP) | the routes below |

## Contract changes (all additive)

- **C1, tag `query` (owner U14):**
  - `GET /query/search?q&type&limit`: `q` 1 to 500 characters, `limit` 1 to 50; each result gains `freshness`, `lastReviewedAt`, `pendingChange` and `url` beside today's fields.
  - `POST /query/answers` body `{ question }` (1 to 2,000); `200` `Answer { status: answered | no-match | unavailable, answer?, aiGenerated, citations: [Citation], citationsDropped, results: [SearchResult], gapOffer? }`. Works for people, service accounts (MCP) and matched chat users. Model-backed, 30-second caller time-out (C1).
  - `POST /conversations` body `{ text }` (the first message) `201 { conversation, messages }`; `GET /conversations` (mine, newest first, cursor-paged); `GET /conversations/{id}` (with messages); `DELETE /conversations/{id}` (`204`); `POST /conversations/{id}/messages` body `{ text }` or `{ action: create-draft | decline-draft, respondsTo }` `201 { messages }` (the new person message, if any, and the engine's reply). People only (`403` for service accounts and chat users); `404` for another person's, another organisation's or an expired conversation; `409 conflict` for a second reply to an impact message; `409 conversation-full` at 200 messages (new problem code).
  - `GET /items/{itemId}/life-summary` `200 { status: ok | unavailable, overview?, entries?, aiGenerated, generatedAt? }`.
  - `GET`/`PUT /settings/ask` `{ conversationRetentionDays }` (Admin; tag `settings`, owner U14 for this path).
  - New schemas `SearchResult`, `Answer`, `Conversation`, `ConversationMessage`, `LifeSummary`; `Citation` is shared with U17.
- **C2:** `search_knowledge` and `ask` output follows the shapes above; `status` per result is `approved` with `freshness` and `pendingChange` beside it (meets "approved | pending | stale" with separate fields). No new tool.
- **C3:** job type `conversation.expire`, daily, payload `{ organisationId, date }`, idempotency key `<organisationId>:<date>`, handled in `api`.
- **C5:** task `search-terms` (light tier, like `summarise` and `draft`).
- **C7:** U6 exposes `createDraft(trx, principal, input)` and `discardDraft(trx, draftId)` (system use, current organisation only, no-op when the draft is gone) to U14.
- Every new route and the new job type get an organisation-isolation test (NFR14).

## Assumptions & Open Questions

- Time budgets inside the 5-second target (NFR2) for the search-words call and the answer call, and rate limits for `POST /query/answers` and conversations, are set in NFR Requirements.
- Whether the answer model may be the light tier for short questions is left to NFR design; the gateway picks the tier from the task (C5).
- U19 builds the `/settings/ask` field; U18 builds the Ask screen and the life summary panel.
