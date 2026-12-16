# Functional Specification — u15-mcp-server

**Unit:** U15 `u15-mcp-server` (service, S). **Stories:** US2.11 An AI agent proposes a change, US4.1 An AI agent reads organisational context. **Requirements:** FR7.1 to FR7.4, FR11.5, NFR2. **Contracts:** C2 (MCP), C1 (service-account routes). Data: `entities.md`. Rules: `rules.md`.

## Scope

Already built and kept (U1, U3, U6, U14): `/mcp` over Streamable HTTP, stateless; tools `search_knowledge`, `get_item`, `get_item_links`, `propose_change`; agent proposals with origin `ai-agent` shown as "AI agent"; U2's create and revoke routes for service accounts.

U15 builds:
- the `ask` tool (BR2.1, BR2.2);
- a tool list per role, leaving `propose_change` out for Reader agents (BR1.1, BR1.2);
- refusing the extraction account and people's sessions at `/mcp`, with the account's purpose carried on the Principal (BR1.3);
- one shared answer-limit check used by U14's routes and the `ask` tool, and `retryAfter` in MCP tool errors (BR2.2);
- `GET /v1/service-accounts` to list agent accounts (BR4.1);
- the "AI agents" section in Settings (BR4.1, BR4.2).

U15 does not build: any new knowledge rule; the chat assistant (U16); key rotation or expiry (a lost key is revoked and replaced).

## Decisions from the questions

| Question | Answer | Where it lands |
|---|---|---|
| Q1 `ask` for agents | Yes, sharing the 60 answers a minute | BR2.1, BR2.2 |
| Q2 How an Admin gives access | An AI agents section in Settings | BR4.1, BR4.2 |
| Q3 propose for Readers | Hidden from the list, refused if called | BR1.1, BR1.2 |

## Workflows

### WF1 An agent connects and lists tools
1. The agent sends `initialize` then `tools/list` to `https://<organisation address>/mcp` with `Authorization: Bearer <key>`.
2. The access pipeline resolves the key to an active service account of this organisation and its purpose; a refusal is an HTTP problem before any MCP message is read (BR1.3).
3. The server is built for this request with the tools for the account's role, `propose_change` only for a Contributor (BR1.1), and answers.

### WF2 An agent reads
1. `search_knowledge`, `get_item` or `get_item_links` run as the account (BR5.1). Pending changes are listed apart as "not yet approved" (AC4.1.2).

### WF3 An agent asks
1. `ask { question }` counts against the organisation's answer limit (BR2.2); over it, `isError` `rate-limited`.
2. U14's answer service runs as the account; the result is returned with citations and status (BR2.1).

### WF4 An agent proposes
1. A Contributor calls `propose_change` with an idempotency key; U6 stores an `ai-agent` proposal and routes it to the owners (BR3.1).
2. A Reader's request has no `propose_change`; a call to it gets the library's unknown-tool JSON-RPC error and nothing is stored (BR1.2).

### WF5 An Admin sets up an agent
1. Settings → AI agents lists agent accounts (`GET /v1/service-accounts`).
2. Create: name and role → `POST /v1/service-accounts` → the key is shown once with the MCP address and a Claude connection example (BR4.2).
3. Revoke: confirm → `DELETE /v1/service-accounts/{id}`; the list shows it deactivated.

## Tool list by role

| Tool | Reader | Contributor |
|---|---|---|
| `search_knowledge` | yes | yes |
| `get_item` | yes | yes |
| `get_item_links` | yes | yes |
| `ask` | yes | yes |
| `propose_change` | no (not registered; a call gets the unknown-tool error) | yes |

## Contract changes (additive)

- **C2:** the `ask` tool C2 already lists is built now; its input is refined to `question` 1 to 2,000 characters and its output to `{ status: answered | no-match | unavailable, answer?, citations[]: { itemId, title, owners, sources, freshness, pendingChange, url }, results? }`. `rate-limited` (with `retryAfter`) joins the tool error codes. `tools/list` depends on the account's role. Only agent-purpose service accounts may call `/mcp`; the refusals for keys, other organisations and suspended organisations are HTTP problems, not `isError` (C2's text corrected).
- **C1 (identity tag):** `GET /v1/service-accounts` (Admin; 403 otherwise) → `{ serviceAccounts[]: AgentAccountView }`, agent purpose only, active first then newest first, at most 200.

## Acceptance criteria

| AC | How U15 meets it |
|---|---|
| AC2.11.1 | WF4, BR3.1 |
| AC2.11.2 | BR1.2, BR3.1 |
| AC2.11.3 | BR1.1, BR1.2 |
| AC4.1.1 | WF2, WF3 (approved rule with owner and source; the 5-second target is met by the read tools, which use no model) |
| AC4.1.2 | WF2, BR2.1 |
| AC4.1.3 | BR5.1 |
