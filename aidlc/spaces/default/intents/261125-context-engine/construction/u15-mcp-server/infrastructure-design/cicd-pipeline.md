# CI/CD Pipeline — u15-mcp-server

Upstream: `nfr-design/performance-design.md` (PD5), `nfr-design/security-design.md` (SD9), `functional-design/functional-spec.md`.

Uses the existing `.github/workflows/ci.yml`; no new job.

| Job | Change |
|---|---|
| `checks` (lint, typecheck, unit and integration tests, 80% coverage, `scripts/check-isolation.ts`) | Picks up `*.u15.test.ts` and `api/test/isolation/isolation.u15.test.ts` by name; the isolation check now requires `isolation: tool ask` (since `ask` joins `TOOL_NAMES`) |
| `load-u3` | `test/load/u3-paths.txt` gains `api/src/mcp/**`, `api/src/db/with-organisation.ts` and `api/src/access/rate-limits.ts` (the file's own glob form; `alerts.ts` and `metrics.ts` need no load run); `test/load/u3.load.ts` gains the MCP scenario (20 agents × 270 `search_knowledge` calls a minute, p95 < 1 s, no 5xx, no `rate-limited`) |
| `end-to-end` | New `e2e/w-mcp-server.u15.test.ts`, added to both e2e invocations beside `w-extraction.u9.test.ts`: it first asserts the organisation has no AI model set (`GET /v1/settings/ai-model` reports not configured) and skips the `ask` check otherwise; an Admin creates a Reader and a Contributor agent through `/v1/service-accounts` with run-unique names and revokes both at the end; each lists tools over `/mcp` (Reader without `propose_change`); the Contributor proposes a change and it is pending in the owner's inbox; the Reader's `propose_change` is refused; `ask` with no AI model set returns `unavailable` with search results; a revoked key gets 401 |
| Deploy on merge, release on tag | Unchanged |

Rollback rehearsal: none needed (no migration).

## Summary

- No new CI job: the unit and isolation tests, the read-load job and one new end-to-end file cover U15.
