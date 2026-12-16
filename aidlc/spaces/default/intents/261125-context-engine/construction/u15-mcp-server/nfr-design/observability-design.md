# Observability Design — u15-mcp-server

Upstream: `nfr-requirements/observability-requirements.md` (NFR13.1 to NFR13.4, NFR6.2).

## OD1 Metrics (NFR13.1, NFR13.2, NFR13.3)

- `mcp_tool_duration_seconds{tool, outcome}` already exists with both labels (`api/src/metrics.ts`). U15 bounds `outcome`: the wrapper maps the error to one of `ok` or the C1 codes `rate-limited`, `forbidden`, `not-found`, `validation-failed`, `dependency-unavailable`, `internal`; any other `ProblemError` code becomes `other`. At most 5 tools × 8 outcomes = 40 series.
- New `Counter mcp_refused_total{reason}` with `unauthenticated` or `not-agent`, incremented in the `/mcp` route gate.

## OD2 Alert (NFR13.4)

`api/src/alerts.ts`: `Sample` gains `mcpCalls` and `mcpInternal`. `take()` sums `mcp_tool_duration_seconds_count` over every series (all tools and outcomes) into `mcpCalls`, and over series with `outcome="internal"` into `mcpInternal` (a new summing read; the existing `HISTOGRAMS` loop, which takes one series, is not used for this). Rule `mcp_errors` (P2): over the last 10 minutes of samples, Δ`mcpCalls` ≥ 20 and Δ`mcpInternal` / Δ`mcpCalls` > 5%. Firing line `mcp_errors P2 firing`, matching the uptime filter. Unit test with a fake registry.

## OD3 Logs (NFR6.2)

One line per tool call from the wrapper (security design SD7) and one per refusal (SD2). No arguments, results or keys.

## Summary

- Each tool's speed and outcome are counted; refusals are counted; one alert for a burst of internal errors.
