# Monitoring Design — u16-chat-assistant

Upstream: `nfr-design/observability-design.md` (OD1 to OD5), `nfr-design/reliability-design.md` (RD6). Existing: `api/src/alerts.ts`, `.github/workflows/uptime.yml`.

| What | Where | Detail |
|---|---|---|
| Metrics | `chatbot` private `/metrics`; reported into the `api` every 15 s (OD2) | as OD1; the `api` serves them on its private `/metrics` with the rest |
| Alerts | `api/src/alerts.ts` | `chat_step1_slow`, `chat_delivery_failing`, `chat_errors`, `chat_reports_missing` (P2), `chat_lookup_refusals` (P3); delivered the way existing alerts are (`/alerts`, read by the uptime workflow) |
| Uptime | `.github/workflows/uptime.yml` | second probe `https://${{ vars.SERVICE_ADDRESS }}/chat/health`, same schedule and failure handling as `/healthz` |
| Compose health | `compose.yaml` | `chatbot` health check (RD6) |
| Logs | stdout JSON, collected like the other containers | `chat_question`, `chat_delivery`, `chat_event_abandoned` lines without content (SD7) |
| Load | CI job `load-u16` | PD5 thresholds; a miss fails the job |

Runbook note (in `deploy/README.md` "Chat apps"): `chat_reports_missing` or a failing `/chat/health` → `docker compose logs chatbot`, `docker compose restart chatbot`; `chat-app-failing` notification → the Admin pastes new keys.

## Summary

- The chatbot's numbers reach the existing alert checker; an external probe covers the chatbot being down.
