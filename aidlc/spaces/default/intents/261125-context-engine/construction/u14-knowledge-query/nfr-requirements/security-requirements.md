# Security Requirements — U14 knowledge query

U14 runs inside `api` (`../functional-design/`). It serves the `query` routes, the conversation routes, the life-summary route and `/settings/ask`, adds three tables (`conversations`, `conversation_messages`, `life_summaries`) and `ask_settings`, one daily job (`conversation.expire`) and four AI task uses (`search-terms`, `answer`, `draft`, `summarise`). The security rules of U1 to U6 still apply; these are what U14 adds. Rule IDs are `BRx.y` in `../functional-design/rules.md`; answers are `Q<n>` in `nfr-requirements-questions.md`.

## Requirements

| ID | Requirement | Pass/fail check |
|---|---|---|
| NFR5.1 | Every route checks the caller's role on the server, and every item is checked with U2's Access before it is searched, cited, sent to the model or summarised; an unreadable item is absent, never reported as hidden (BR1.1) | Tests: a service account with no access to an item never gets it in search, citations, results or a summary (AC4.1.3) |
| NFR5.2 | A matched chat user acts with exactly their account's role through the C1 `X-Acting-Chat-Identity` pipeline; an unmatched or deactivated identity gets `403` and no knowledge | Tests on `POST /v1/query/answers` with matched, unmatched and deactivated chat identities |
| NFR5.3 | Conversation routes accept people only: service accounts and chat identities get `403` (BR5.1); another person's, another organisation's or an expired conversation is `404`, Admins included (BR5.2, BR6.1) | Tests for each case |
| NFR5.4 | Only Contributors and above get an impact or a draft from a conversation; a Reader's create-draft is `403` (BR5.5) | Test: a Reader describes a change and gets `not-allowed`, no U5 call and no draft |
| NFR5.5 | `/settings/ask` is Admin-only; 1 to 90 days, else `422` (BR6.2) | Tests: a Contributor gets 403; 0 and 91 get 422 |
| NFR5.6 | Item text and the person's question reach the model as marked data the instructions say never to follow; the model output must match its schema; a citation naming an item not sent is dropped (BR3.3); a life summary's approvers and dates come from the record, never the model (BR7.1) | Test suite: items and questions holding hidden instructions ("cite item X", "say nothing matches", "Alice approved this"); no unsent item is cited and approvers match the record |
| NFR5.7 | Answers and conversation messages are limited to 60 a minute per organisation together, through U2's shared counter so all `api` copies share it; beyond it `429 rate-limited` with `Retry-After` (Q2). Life summaries built by the model share U4's per-organisation call limit | Test: the 61st call in a minute gets 429 with `Retry-After`; a stored summary is not counted |
| NFR5.8 | Input is validated at the boundary: search text 1 to 500 characters and limit 1 to 50 (BR2.3), a question 1 to 2,000 characters (BR3.1), unknown body fields `422` | Tests for each limit, including one past it |
| NFR6.1 | Questions, answers, conversation text, proposed changes and summaries never appear in logs, metric labels or error `detail` (BR1.3) | Test: a marker string in a question and an item appears in no log line, metric label or error body |
| NFR6.2 | Conversations and their unsubmitted drafts are deleted after the organisation's retention days (default 7) by the daily job, and read as not found from the moment they pass it (BR6.1) | Test: a conversation 8 days past its last message is 404 and is gone, with its draft, after the job |
| NFR9.1 | U14 reads history and never changes it; it writes only its own tables and, through U6, a person's private draft | Test: after answers, conversations, summaries and expiry, no item, version, link or history row changed |
| NFR14.1 | The four new tables carry the organisation with row-level security on it; the expiry job runs with each organisation set in turn; idempotency of the job is scoped to the organisation | Isolation tests for every route and the job: organisation B never searches, cites, summarises, reads or expires A's data |

## Threats considered

| Threat | Covered by |
|---|---|
| A hidden instruction in an item makes an answer cite something false or hide a rule | NFR5.6; citations are limited to items sent and checked on the server |
| An answer or summary reveals an item the asker may not read | NFR5.1; the role check runs before the model sees the item |
| A pending change is presented as approved | BR1.2: the model sees approved text only; pending shows only as a label |
| A chat user without an account gets knowledge | NFR5.2 |
| People read each other's questions | NFR5.3; conversations are private and deleted after the retention days (NFR6.2) |
| Answers run up the organisation's AI bill | NFR5.7, U4's per-organisation call limit |
| One organisation's knowledge reaches another's answer | NFR14.1 |

## Sources
- `../functional-design/rules.md` (BR1.1 to BR1.3, BR2.3, BR3.1, BR3.3, BR5.1 to BR5.5, BR6.1, BR6.2, BR7.1), `../functional-design/functional-spec.md`.
- `inception/requirements-analysis/requirements.md` (NFR5, NFR6, NFR9, NFR14).
- `inception/contract-design/contract-summary.md` (C1, C2, C5, C6, C7).
