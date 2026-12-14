# Security Design — U14 knowledge query

Designs for `../nfr-requirements/security-requirements.md` (NFR5.1 to NFR5.8, NFR6.1, NFR6.2, NFR9.1, NFR14.1). It reuses the controls U1 to U6 and U17 already built: U2's request pipeline and Access, U2's shared rate-limit counter, U4's marked-data prompts and output schemas, and the organisation-scoped transaction `withOrganisation`.

## Who may call what (NFR5.1 to NFR5.5)

| Route | Allowed principals | Role |
|---|---|---|
| `GET /v1/query/search`, `POST /v1/query/answers` | people, service accounts, matched chat identities | Reader or higher |
| `/v1/conversations/*` | people only | Reader or higher; draft and impact need Contributor |
| `GET /v1/items/{id}/life-summary` | people, service accounts, matched chat identities | can read the item |
| `/v1/settings/ask` | people only | Admin |

- The principal kind and role come from U2's `resolvePrincipal`; chat identities arrive through the existing `X-Acting-Chat-Identity` pipeline and are refused unless matched to an active account (NFR5.2).
- Conversation reads and writes always filter on `owner_user_id = principal.userId` in the query itself; a miss is `404`, never `403`, so a conversation's existence is not revealed (NFR5.3).
- Every item, before it is searched, cited, sent to the model or summarised, passes `Access.canRead` for the caller's stored role. The check runs before the prompt is built, so an unreadable item never reaches the model (NFR5.1).

## Prompt-injection defence (NFR5.6)

- Item text and the person's question go into the prompt only through U4's `promptWithData`, which wraps them in a random boundary the instructions say never to follow.
- Each model output is parsed with a zod schema; anything else is `invalid-output` and handled as `unavailable`.
- Citations are checked against the set of item ids sent; any other id is dropped and counted (`ce_query_citations_dropped_total`). An answer whose citations are all dropped is replaced by the search results with "cannot answer right now".
- In life summaries the model writes only the plain-language text per change; approvers, dates and version numbers are taken from the history record and joined in by code (BR7.1).
- Pending changes are never in the prompt; they reach the answer only as a label set by code (BR1.2).

## Rate limit (NFR5.7)

A new entry `askAnswer: { name: 'ask_answer', windowSeconds: 60, max: 60 }` in U2's `LIMITS`, keyed by organisation and hit once per `POST /query/answers` and per conversation message, before any model call. Past it: `429 rate-limited` with `Retry-After` set to the seconds left in the window. Search and stored summaries do not count.

## Input validation (NFR5.8)

zod schemas at the route for every body and query: search text 1 to 500, limit 1 to 50, question and message 1 to 2,000 characters, retention days 1 to 90, unknown fields refused (`.strict()`), each returning `422` with field errors in the C1 problem shape.

## Keeping text out of logs (NFR6.1)

- Request logging records route, status, duration and ids only; U14 never logs a body.
- Metric labels are fixed enums (route, outcome, stage).
- Error `detail` strings are fixed sentences; model errors are mapped to U4's reason codes, never echoed.

## Retention (NFR6.2)

Reads check `last_message_at + retention days > now` in the query, so a conversation past its time is `404` even before the expiry job runs. The job then deletes it and, through U6's `discardDraft`, its unsubmitted draft (see `reliability-design.md`).

## Tenancy and history (NFR14.1, NFR9.1)

- `conversations`, `conversation_messages`, `life_summaries` and `ask_settings` carry `organisation_id` with the same row-level-security policy as other tables; all access runs inside `withOrganisation`.
- U14's database grants: select, insert, update, delete on its own four tables only; reads of items and history go through U3's reader; drafts through U6's interface. No grant on history tables.

## Sources
- `../nfr-requirements/security-requirements.md`, `../functional-design/rules.md`, `inception/contract-design/contract-summary.md` (C1, C5, C7).
