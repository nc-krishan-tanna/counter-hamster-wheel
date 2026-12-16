# Entities — u15-mcp-server

Upstream: `inception/units-generation/unit-of-work.md` (U15), `inception/user-stories/stories.md` (US2.11, US4.1), `inception/requirements-analysis/requirements.md` (FR7.1 to FR7.4, FR11.5, NFR2), `inception/domain-design/components.md` (the MCP server component inside `api`), `inception/contract-design/contract-summary.md` (C1, C2). Answers: `functional-design-questions.md`.

U15 adds **no table**. It reuses, and does not own: U2's `ServiceAccount` (`service_accounts`: name, role Reader or Contributor, status, purpose `agent` or `extraction`, created by and when) and its key (`apikey`, hashed, shown once); U3's `Item` and links; U6's `Proposal` (origin `ai-agent`); U14's `Answer` and search results. The shapes below are views U15 returns, not stored records.

```yaml
entities:
  - name: AgentAccountView
    description: One AI agent account as the Settings "AI agents" list shows it (Q2). Read from service_accounts with purpose agent; the extraction account is never listed.
    attributes:
      - { name: serviceAccountId, type: id, required: true }
      - { name: name, type: string, required: true, max: 120 }
      - { name: role, type: enum, required: true, allowed: [Reader, Contributor] }
      - { name: status, type: enum, required: true, allowed: [active, deactivated] }
      - { name: createdAt, type: timestamp, required: true }
      - { name: createdBy, type: string, required: false, description: the Admin's display name, null when that user is gone }
    constraints:
      - the key is never part of this view; it is shown once, in the create reply (U2 BR4.2)
      - only Admins can read the list
    relationships:
      - { to: ServiceAccount, cardinality: "one-to-one", direction: "view of one agent account" }

  - name: McpConnection
    description: What an Admin needs to connect an agent, shown beside the new key (Q2).
    attributes:
      - { name: address, type: string, required: true, description: "https://<organisation address>/mcp" }
      - { name: transport, type: string, required: true, description: streamable-http }
      - { name: header, type: string, required: true, description: "Authorization: Bearer <key>" }

  - name: AgentToolList
    description: The tools an agent is offered, by its role (Q3).
    attributes:
      - { name: role, type: enum, required: true, allowed: [Reader, Contributor] }
      - { name: tools, type: list, required: true, description: "Reader: search_knowledge, get_item, get_item_links, ask. Contributor: the same plus propose_change." }
```

## Summary

- No new data. Agent accounts already exist (U2); U15 adds a way to list them for the Settings screen.
- An agent account is a Reader or a Contributor; the role decides which tools it is offered.
- The key is shown once when the account is made, with the MCP address and how to connect.
