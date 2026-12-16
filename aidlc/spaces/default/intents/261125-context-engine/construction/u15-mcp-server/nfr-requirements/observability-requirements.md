# Observability Requirements — u15-mcp-server

Upstream: `functional-design/functional-spec.md`, `functional-design/rules.md` (BR2.2), `inception/requirements-analysis/requirements.md` (NFR13, NFR6). Answers: `nfr-requirements-questions.md` (Q2 A).

| ID | Requirement | Detail |
|---|---|---|
| NFR13.1 | Tool speed | Existing `mcp_tool_duration_seconds{tool}` covers `ask` too; SLIs: p95 of read tools under 5 s, `ask` under 10 s |
| NFR13.2 | Tool outcomes | The existing `mcp_tool_duration_seconds` gains an `outcome` label (`ok` or the C1 error code: `rate-limited`, `forbidden`, `not-found`, `unavailable`, `internal`); its `_count` series gives call counts, so no separate counter. No organisation or agent label (bounded labels) |
| NFR13.3 | Refused callers | New counter `mcp_refused_total{reason}` with reason `unauthenticated` or `not-agent`, counted in the `/mcp` route's refusal path; suspended organisations are already counted by the pipeline. Each refusal also writes one log line (reason, organisation id when known, no key) |
| NFR13.4 | Alert | `mcp_errors P2 firing` when `internal` outcomes exceed 5% of tool calls over 10 minutes (with at least 20 calls); name matches the uptime filter `^[a-z_]+ P[12] firing`; added to `api/src/alerts.ts`'s rule list |
| NFR6.2 | Per-call log | One JSON line per tool call: `tool`, `serviceAccountId`, `organisationId`, `outcome`, `durationMs`; no question, search words, item text or answer (Q2) |

## Summary

- Speed and outcomes of every tool are counted, without per-agent labels.
- One alert for a burst of internal errors.
- Each call is logged without the words asked.
