# Performance Requirements — u15-mcp-server

Upstream: `functional-design/functional-spec.md`, `functional-design/rules.md` (BR2.1, BR2.2), `inception/requirements-analysis/requirements.md` (NFR2, NFR4), `inception/contract-design/contract-summary.md` (C2). Answers: `nfr-requirements-questions.md`.

| ID | Requirement | Target | How measured |
|---|---|---|---|
| NFR2.1 | Read tools are quick | `search_knowledge`, `get_item`, `get_item_links` return within 5 s for 95% of calls (NFR2); the design budget is 1 s at p95 on the reference host with 10,000 items, so the 5 s promise holds with headroom | `mcp_tool_duration_seconds{tool}` p95; integration test with a 5 s deadline |
| NFR2.2 | `ask` follows U14's targets | No-match and search-only replies within 5 s, AI-written answers within 10 s, both at p95; hard stop at U14's 28 s request deadline | `mcp_tool_duration_seconds{tool="ask"}`; U14's answer histograms |
| NFR2.3 | Building the per-request server is cheap | Building the server and its role's tool list adds under 10 ms per request (p95) | unit timing test over 1,000 builds |
| NFR2.5 | Every tool has a deadline | Read tools and `propose_change` stop at 10 s with `isError` `unavailable`; `ask` at U14's 28 s |  unit test with a slow fake |
| NFR2.4 | `tools/list` and `initialize` are quick | Within 200 ms at p95 (no database call beyond the key lookup) | integration test |
| NFR4.1 | Fits the reference host | Everyday agent load, 20 agents × 30 search calls a minute (10 a second), keeps read tools under 1 s at p95 on the reference host. The 300-a-minute per-agent limit is a safety cap for a runaway agent, not a load every agent is sized to make at once (changed 2026-12-16 after the CI load run: 90 a second queued to a 66 s p95; the person chose everyday load) | U13 load test path list gains `api/src/mcp/` |

## Summary

- Read tools stay well inside the 5-second promise because they use no AI model.
- `ask` keeps U14's targets (5 s without AI, 10 s with AI).
- Tool lists per role cost almost nothing to build.
