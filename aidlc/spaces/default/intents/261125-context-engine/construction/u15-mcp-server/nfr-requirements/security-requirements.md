# Security Requirements — u15-mcp-server

Upstream: `functional-design/functional-spec.md`, `functional-design/rules.md` (BR1.1 to BR1.3, BR2.2, BR4.1, BR4.2, BR5.1), `inception/requirements-analysis/requirements.md` (NFR5, NFR6, NFR9, NFR14), `inception/contract-design/contract-summary.md` (C1, C2). Answers: `nfr-requirements-questions.md` (Q1 A, Q2 A).

## Authentication and who may call

| ID | Requirement | Verified by |
|---|---|---|
| NFR5.1 | `/mcp` accepts only a bearer key of an active service account whose purpose is `agent`. The key lookup returns the account's purpose: a migration drops and recreates the security-definer function `auth_service_account` (its return shape changes) so it also returns `purpose`, re-applying its owner and grants, and `Principal` carries it for service accounts. | migration test; integration test per case |
| NFR5.2 | The purpose check sits in the `/mcp` route, not the shared access pipeline, so the extraction account keeps its own `/v1` internal routes. The `/mcp` route requires `purpose === 'agent'`: the extraction account, and the worker's system principal built from the internal worker token (`systemPrincipal` in the pipeline, which has no purpose), get HTTP 403 `forbidden`. | integration tests for both |
| NFR5.3 | No key, an unknown key, a revoked key, or a person's session at `/mcp` gets HTTP 401 `unauthenticated` (unchanged: `/mcp` takes bearer keys only). This corrects BR1.3's "403 for a person's session". | integration tests |
| NFR5.4 | A key used at another organisation's address gets 404 `not-found`; a suspended organisation 403 `organisation-suspended` (existing pipeline behaviour, now tested for `/mcp`). | integration tests |

## Authorisation

| ID | Requirement | Verified by |
|---|---|---|
| NFR5.5 | A Reader agent's `tools/list` has no `propose_change`; a call to it gets the MCP library's unknown-tool error and stores nothing. U6's `canPropose` stays as the second guard. | integration test: Reader lists 4 tools; call refused; proposal count unchanged |
| NFR5.6 | Every tool runs as the agent account inside the organisation's transaction, so row-level security and U2 access rules apply; an item the agent cannot read is `not-found` (AC4.1.3). | integration test with a restricted item |
| NFR5.7 | `GET /v1/service-accounts` is Admin-only (403 for every other role and for service accounts), lists agent-purpose accounts only, and reads inside the organisation's transaction. | route tests per role |

## Rate limits

| ID | Requirement | Verified by |
|---|---|---|
| NFR5.8 | `ask` counts in `LIMITS.askAnswer` (60 a minute per organisation, shared with people). Over it: `isError`, code `rate-limited`, `retryAfter` in seconds. | integration test with the limit lowered |
| NFR5.9 | Search and read tools (`search_knowledge`, `get_item`, `get_item_links`) are limited to 300 calls a minute per agent account (new `LIMITS.mcpRead`, keyed on the service account). Over it: `isError`, `rate-limited`, `retryAfter`. `propose_change` keeps U6's `proposalRaise` limit. (Q1) | integration test |

## Data protection and the key

| ID | Requirement | Verified by |
|---|---|---|
| NFR5.11 | Request bodies to `/mcp` are capped at 1 MB (Fastify's default, kept by security design SD8 because `propose_change` content up to 100,000 characters can reach about 400 KB in UTF-8); larger gets 413. | integration test |
| NFR5.10 | The agent's key exists only in the create reply and the page's memory: only its hash is stored (U2); it is never written to browser storage, never logged by `api` or `web`, never in the list reply. | web test: no `localStorage`/`sessionStorage` write; log scan test; list reply has no key field |
| NFR6.1 | Each tool call is logged with tool name, agent account id, organisation id, outcome code and duration; never the question, search words, item text or answer. (Q2) | log scan test over every tool |
| NFR9.1 | Agent proposals keep U6's history (origin `ai-agent`, account name); U15 adds no way to edit or delete it. | existing U6 tests stay green |

## Isolation

| ID | Requirement | Verified by |
|---|---|---|
| NFR14.1 | `ask` joins `TOOL_NAMES`, so `scripts/check-isolation.ts` requires an `isolation: tool ask` test; that test and the existing four prove an agent of one organisation cannot read another's items. | CI isolation check |
| NFR14.2 | `GET /v1/service-accounts` gets an isolation test: an Admin of one organisation never sees another's agents. | CI isolation check |

## Threats considered

- **Runaway or misused agent:** the per-agent read limit (NFR5.9) contains reads. `ask` has only the organisation's shared 60 a minute (NFR5.8, the person's choice in functional design Q1): this caps model cost but does not protect people's share — one busy agent can use the whole minute and people wait up to a minute. Accepted trade-off; Admins see it in `mcp_tool_calls_total` and revoke or downgrade the agent (U2).
- **Guessing keys at /mcp:** keys are 256-bit random, so guessing is not practical; refused calls are counted (NFR13.3) and logged (NFR6.2) so a flood is visible.
- **Extraction account misuse at /mcp:** refused by purpose (NFR5.2).
- **Prompt injection through item text into `ask`:** U14's prompt-with-data handling applies unchanged; `ask` cannot change knowledge, only `propose_change` can, and that needs a person's approval.
- **Key leak on screen:** shown once, never stored in the browser or logged (NFR5.10).

## Summary

- Only agent accounts can use `/mcp`; the extraction account is refused by its purpose.
- Reader agents don't get "propose a change".
- Each agent gets 300 search and read calls a minute; `ask` shares the 60-a-minute answer limit.
- Each call is logged without the words asked.
