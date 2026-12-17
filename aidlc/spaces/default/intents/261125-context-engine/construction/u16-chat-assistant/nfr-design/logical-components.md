# Logical Components — u16-chat-assistant

Upstream: `functional-design/functional-spec.md`, this stage's designs, `inception/contract-design/contract-summary.md`.

| Component | Where | Responsibility |
|---|---|---|
| Webhook intake | `chatbot/src/intake/` | Limits, key lookup by address, Slack HMAC and Teams token checks, acknowledgement (SD1, PD1) |
| Key cache | `chatbot/src/keys.ts` | Bounded LRU of organisation keys and `404`s (SD4, SC1) |
| Question flow | `chatbot/src/flow.ts` | Identity refresh, step 1 within budget, step 2, gap offer (PD2, PD3, RD1) |
| Reply router | `chatbot/src/reply/` | `ReplyTarget` selection and platform rendering (Block Kit, Adaptive Cards); the only module that posts (SD3) |
| Platform clients | `chatbot/src/platforms/slack.ts`, `teams.ts` | Official SDK calls through the allow-listed HTTP client (SD4) |
| Delivery endpoint | `chatbot/src/delivery.ts` | `POST /internal/deliveries` (SD5, RD3) |
| Metrics reporter | `chatbot/src/metrics.ts` | Registry and 15 s reports (OD1, OD2) |
| API client | `chatbot/src/api-client.ts` | The generated `/v1` client plus the internal routes, with system token and headers (SD2) |
| Chat apps (Admin) | `api/src/identity/` | Routes, key checks, sealing (SD6) |
| Chat internal routes | `api/src/chat/` | By-address lookup, identities, notifications, health, observations (SD2, OD2) |
| Notification hooks | `api/src/notifications/notify.ts`, `api/src/freshness/emails.ts` | Publish `notification.deliver` (BR6.2) |
| Delivery handler | `worker/src/chat/` | Calls `chatbot` (RD2) |
| Settings UI | `web/src/screens/settings/` | Chat apps section; Chat column in notification settings |
| Job type | `db/src/queues.ts` | `notification.deliver` in `JOB_TYPES` and `QUEUE_OPTIONS` (RD2) |
| Routing | `deploy/caddy-routes.caddy` | `handle /chat/*` → `reverse_proxy {$CHATBOT_UPSTREAMS:chatbot:3100}`, Host passed through (SD1) |
| Containers | `compose.yaml`, `compose.hosted.yaml` | `chatbot` service (public port 3100 behind Caddy, private port 3101 for `/health`, `/metrics`, `/internal/deliveries`; `healthcheck` on `http://localhost:3101/health`; `mem_limit: 256m`); `worker` gains `CHATBOT_INTERNAL_URL` and `api` already reads `SYSTEM_TOKEN_CHATBOT` |
| Probe | `.github/workflows/uptime.yml` | Second probe of `/chat/health` (RD6) |
| Load test | `test/load/u16.load.ts`, `test/load/u16-paths.txt`, CI job `load-u16` (PD5) | |

## Summary

- A new `chatbot` package with intake, flow, reply router and delivery; small additions in `api`, `worker` and `web`.
