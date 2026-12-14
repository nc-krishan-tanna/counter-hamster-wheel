# Functional Design Questions: U14 u14-knowledge-query

Unit: U14 knowledge query (service, M). Stories: US3.6, US4.1, US4.4, US4.5 (`inception/units-generation/unit-of-work-story-map.md`). Requirements: FR7.1, FR7.2, FR7.4, FR8.1 to FR8.3, FR9.5, FR11.5, NFR2, NFR6, NFR10, NFR14.

Already settled elsewhere, so not asked again:
- Answers use approved knowledge only, cite each item with its owner and source, mark a cited item that has a pending change as "not yet approved", and say when a stale item was last reviewed (FR7.2, FR8.1, FR8.3, AC4.1.2, AC4.5.1 to AC4.5.3).
- Role checks run on every search and answer, for people, service accounts and matched chat users (FR11.5, C1 rules).
- Text search already exists from U3 (title, content, why and text fields of current approved, unarchived items; `GET /v1/query/search`).
- Drafts and gap requests are U6's: a gap is created only when the person accepts (BR7.1 in U6), and it reaches Approvers as an unowned-item request (BR7.2 in U6).
- When the AI model is unavailable, the answer says it cannot answer right now and the matching search results are still shown (C5, interaction-spec AskConversation "unavailable"); a life summary says so and the full history is still shown (AC3.6.2).
- Life summaries are labelled as AI-generated (AC3.6.3).
- A conversation never submits a proposal; it creates a draft only when the person says yes, and they submit it from the editor (interaction-spec AskConversation).

## Q1. [Product] When does an answer count as "nothing approved matches"?

When nothing matches, the reply says so and offers to raise a gap (FR8.2, AC4.4.1). The question is how strict "matches" is. Search can return items that share words with the question but do not actually answer it.

A. Only when search finds no items at all
B. When search finds no items, or the AI reads the items it found and judges that none of them answers the question (if the AI is down, fall back to A)
C. When the best search result scores below a fixed threshold
X. Other (please specify)

[Answer]: B

## Q2. [Product] Where can people hold an Ask conversation that describes a change and turns it into a draft?

A conversation can show the impact of a described change and, on request, create a draft (components.md, KnowledgeQuery). Slack, Teams and MCP currently send single questions (contracts C2, C6).

A. The web Ask screen only; Slack, Teams and MCP ask single questions and get answers (with the gap offer in Slack and Teams)
B. The web Ask screen and Slack and Teams; a draft made in chat is opened from a link to the web editor
C. Everywhere, including MCP agents
X. Other (please specify)

[Answer]: A

## Q3. [Product] How long are Ask conversations and their unsubmitted drafts kept?

The mockups say a conversation's draft is kept for 7 days if not submitted, as a default that can be changed in settings (interaction-spec, Assumptions). Conversations hold people's questions, which may be sensitive.

A. 7 days for both, counted from the last message; fixed for now (no setting yet); after that the conversation and its unsubmitted draft are deleted
B. 7 days for both by default, and an Admin can change the number of days in settings
C. Drafts deleted after 7 days; the conversation itself is kept for 30 days
X. Other (please specify)

[Answer]: B

## Q4. [Architect] How should a question find the items it is answered from?

The answer is written only from the items search finds, so finding the right ones matters. Today there is word-based text search only (U3). Answers must come back within 5 seconds for 95% of questions (NFR2).

A. Use the existing word-based text search directly on the question's words
B. First ask the AI (light model) to turn the question into search words, then run the existing text search; if the AI is down, search the question's words directly
C. Add meaning-based search (vector embeddings stored beside each item) alongside text search
X. Other (please specify)

[Answer]: B
