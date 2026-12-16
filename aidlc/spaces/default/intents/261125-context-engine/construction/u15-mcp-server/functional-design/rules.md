# Business Rules — u15-mcp-server

Upstream: `entities.md`, `functional-design-questions.md`, `inception/contract-design/contract-summary.md` (C2), stories US2.11 and US4.1.

```yaml
rules:
  - id: BR1.1
    name: Tools by role
    rule: A Reader agent is offered search_knowledge, get_item, get_item_links and ask. A Contributor agent is offered the same plus propose_change. The server is already built fresh for each request (stateless), so propose_change is registered only when the calling account is a Contributor; tools/list then shows exactly the role's tools (Q3). TOOL_NAMES stays the full registry of tools that exist, and the CI isolation check calls every tool as a Contributor agent.
    source: Q3, AC2.11.3, FR11.5
  - id: BR1.2
    name: Propose refused for Readers whatever the list says
    rule: A propose_change call from a Reader (for example from a client that cached an older tool list) reaches no handler, because the tool is not registered for that request; the MCP library answers with its standard JSON-RPC error for an unknown tool (invalid params, "tool not found") and nothing is stored. U6's own role check (canPropose, forbidden) stays as a second guard for any other path.
    source: AC2.11.3, AC2.11.2
  - id: BR1.3
    name: Only agent accounts use MCP
    rule: /mcp accepts only service-account keys whose account has purpose agent. The key lookup (repo/principals.ts serviceAccountForApiKey) also reads service_accounts.purpose and the Principal carries it. Refusals are HTTP problems raised before any MCP message is handled, as the access pipeline does today - no or an unknown or revoked key 401 unauthenticated; a person's session 401 unauthenticated (/mcp takes bearer keys only); the extraction account or the worker's system principal 403 forbidden; a key used at another organisation's address 404 not-found; a suspended organisation 403 organisation-suspended. isError results are only for failures inside a tool call (C2's wording is corrected to say so).
    source: C2, NFR14
  - id: BR2.1
    name: ask returns U14's answer
    rule: ask takes a question of 1 to 2,000 characters and returns U14's answer service result (KnowledgeQuery.answer, run as the agent account), with status (answered, no-match or unavailable), answer and citations. Each citation carries its owner, source, freshness and whether a change is pending, so approved and pending stay apart (FR7.2). A no-match answer carries no gap offer (agents can propose_change instead). It keeps U14's 28-second request deadline and U14's targets (search and no-match within 5 s, AI-written answers within 10 s at p95); AC4.1.1's 5 seconds is met by the read tools, which use no model.
    source: Q1, C2, FR7.2
  - id: BR2.2
    name: ask shares the organisation's answer limit
    rule: ask counts in the same limit as people's answers and conversation messages (60 a minute per organisation, U14's LIMITS.askAnswer). U14's private limit check in query/routes.ts moves to one shared function (query/limit.ts, same behaviour) that both the REST routes and the MCP tool call; the MCP server receives the database handle and U14's KnowledgeQuery to use it. Over the limit ask returns isError with code rate-limited and retryAfter (seconds); the MCP error wrapper is changed to pass retryAfter through. Search and read tools are not counted. Trade-off accepted with Q1 - a busy agent can use up the shared minute and people then wait up to a minute; Admins can revoke or change the agent.
    source: Q1, U14 NFR5.7
  - id: BR3.1
    name: Agent proposals are marked
    rule: propose_change records origin ai-agent and the account's name; the owner's inbox shows "AI agent" (existing U6 and U19 behaviour, kept). Nothing changes until a person approves.
    source: AC2.11.1, AC2.11.2, FR7.3
  - id: BR4.1
    name: Admins manage agent accounts in Settings
    rule: Only Admins see the AI agents section. They can list agent accounts, create one with a name (1 to 120 characters) and a role (Reader or Contributor), and revoke one. Revoking stops its key at once. The extraction account is not listed and cannot be revoked here (U2's revoke already refuses it). GET /v1/service-accounts is Admin-only (403 forbidden for others), reads inside the organisation's transaction (row-level security), joins users for the creator's name inside that same transaction, returns agent-purpose accounts only, active first then deactivated, newest first within each, at most 200 (no paging; an organisation has a handful).
    source: Q2, U2 BR4.1
  - id: BR4.2
    name: Key shown once with connection details
    rule: After creating, the screen shows the key once with a copy button, the MCP address of the organisation, and a short example of connecting Claude with that address and key. Leaving the screen hides the key for good; a lost key means revoke and create again. The key exists only in the create reply and the page's memory - only its hash is stored (U2), it is never written to browser storage, never logged by api or web, and never part of the list.
    source: Q2, U2 BR4.2
  - id: BR5.1
    name: Search does not return unreadable items
    rule: search_knowledge, get_item and ask return only items the agent's role may read (U2 access rules, AC4.1.3). An unreadable item is not-found, never "hidden".
    source: AC4.1.3
```

## Summary

- A Reader agent sees four tools; a Contributor also sees propose. A Reader calling propose anyway is refused.
- `ask` gives agents U14's cited answers and shares the 60-a-minute limit with people.
- Admins create, list and revoke agent accounts in Settings; the key is shown once with the MCP address and how to connect Claude.
