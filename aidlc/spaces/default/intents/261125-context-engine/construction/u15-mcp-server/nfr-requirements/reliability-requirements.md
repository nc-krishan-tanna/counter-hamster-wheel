# Reliability Requirements — u15-mcp-server

Upstream: `functional-design/functional-spec.md`, `functional-design/rules.md` (BR2.1, BR3.1), `inception/requirements-analysis/requirements.md` (NFR10).

| ID | Requirement | Verified by |
|---|---|---|
| NFR10.1 | With the AI model down or not set up, `search_knowledge`, `get_item`, `get_item_links` and `propose_change` keep working; `ask` returns U14's `unavailable` status with search results, not an error. | integration test with the gateway failing |
| NFR10.2 | `propose_change` stays idempotent on its `idempotencyKey` (U6): a retried call returns the same proposal, never a second one. | existing test kept |
| NFR10.3 | A failure inside a tool returns `isError` with a C1 code; an unexpected error returns `internal` and is logged with the tool name, never a stack trace or item text to the agent. | unit test |
| NFR10.5 | With the database down, `/mcp` answers HTTP 503 `unavailable` (the existing pipeline behaviour), never a hung request. | integration test with the pool closed |
| NFR10.4 | Revoking an agent stops its next call at once (no cached key). | integration test: revoke, then call gets 401 |

## Summary

- When the AI model is down, agents can still search, read and propose; `ask` says it's unavailable and gives search results.
- Retried proposals never duplicate; revoked keys stop working at once.
