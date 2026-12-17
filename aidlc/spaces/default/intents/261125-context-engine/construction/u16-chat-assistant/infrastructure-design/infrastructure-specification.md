# Infrastructure Specification — u16-chat-assistant

Upstream: `nfr-design/logical-components.md`, `nfr-design/security-design.md` (SD1, SD2, SD4, SD5), `nfr-design/scalability-design.md` (SC1 to SC3), `nfr-design/reliability-design.md` (RD2, RD6), `functional-design/functional-spec.md`, `inception/domain-design/components.md` (ChatAssistant), `inception/contract-design/contract-summary.md` (C6). Existing files: `compose.yaml`, `compose.hosted.yaml`, `deploy/caddy-routes.caddy`, `.env.example`, `deploy/README.md`.

No cloud provider resources: the product runs as containers on one host (NFR12; team practice). U16 adds one container.

## New `chatbot` service (`compose.yaml`; inherited by `compose.hosted.yaml`)

| Setting | Value |
|---|---|
| Image | `${IMAGE_PREFIX:-context-engine}-chatbot:${IMAGE_TAG:-local}`, built from `chatbot/Dockerfile` (`node:26-bookworm-slim`, non-root user, same layout as `worker/Dockerfile`). Because `chatbot` joins the npm workspaces, every existing Dockerfile that copies the workspace `package.json` files before `npm ci` (`api`, `worker`, `db`, `web`) gains `COPY chatbot/package.json chatbot/` |
| Ports | 3100 (webhooks and `/chat/health`, reached only through Caddy) and 3101 (private: `/health`, `/metrics`, `/internal/deliveries`); neither published to the host |
| Environment | `API_INTERNAL_URL=http://api:3000`, `SYSTEM_TOKEN_CHATBOT=${SYSTEM_TOKEN_CHATBOT:-}`, `PORT=3100`, `PRIVATE_PORT=3101`, `NODE_ENV=${CHATBOT_NODE_ENV:-production}`, `SLACK_API_URL=${SLACK_API_URL:-https://slack.com/api}`, `CHAT_ALLOW_TEST_HOSTS=${CHAT_ALLOW_TEST_HOSTS:-}`. No worker token: the delivery endpoint on the private port takes no credential (SD5, revised) |
| Depends on | `api` healthy |
| Health check | `node -e` fetch of `http://127.0.0.1:3101/health`, every 10 s, `timeout: 5s`, 6 retries, `start_period: 10s` (as `api` and `worker`) |
| Logging | `logging: *logging` (the shared log-rotation anchor) |
| Limits | `mem_limit: 256m`, `restart: unless-stopped` |
| Networks | the default Compose network only (same as `api`, `worker`) |

`SYSTEM_TOKEN_CHATBOT` stays optional, so existing upgrades do not break: when it is empty, chat is off. The `chatbot` then answers `404` on `/chat/*` except `/chat/health`, which answers `200 {"chat":"off"}`, and the `api` already refuses chatbot calls without a token. Settings → Chat apps shows "Chat is not switched on for this installation" (the `api` reports whether the token is set). `.env.example`'s comment and a new README section "Chat apps (U16)" say: set `SYSTEM_TOKEN_CHATBOT` (`openssl rand -hex 32`) and restart to turn chat on.

## `worker`

Gains `CHATBOT_INTERNAL_URL=http://chatbot:3101`. No `depends_on` on `chatbot` (so `compose.hosted.yaml`'s `!override` of the worker's dependencies needs no change, and a `chatbot` problem never stops the worker; deliveries then retry, RD2). With chat off, `notify` publishes no `notification.deliver` (nobody has a direct-message reference).

## Caddy (`deploy/caddy-routes.caddy`, used by `Caddyfile` and `Caddyfile.hosted`)

```
@chat path /chat/*
handle @chat {
	# The Host header passes through unchanged: the chatbot finds the organisation from it.
	reverse_proxy {$CHATBOT_UPSTREAMS:chatbot:3100}
}
```

placed after the `@private` block (so `/internal/*`, `/metrics`, `/readyz` stay `404` at the edge) and before the `page` import. The request body limit stays Caddy's default; the `chatbot` enforces 1 MB.

## Database

One migration `db/src/migrations/0027_chat_assistant.ts` (0027 is the next free number): the fields in `functional-design/entities.md`, the `chat-app-failing` notification kind, the `chat-workspace` subject type; row-level security unchanged (all tables already have it). Rollback: the columns are additive and nullable or defaulted; the previous images ignore them.

## Configuration and secrets

- No new secret: `SYSTEM_TOKEN_CHATBOT` already exists; bot keys live sealed in the database with the existing `AI_KEY_ENCRYPTION_KEYS` keyring.
- `deploy/chat/slack-app-manifest.yaml` and `deploy/chat/teams-app/manifest.json` (with placeholder icons) describe the apps; neither holds a key.
- The live copy: `deploy.yml` writes `SYSTEM_TOKEN_CHATBOT` into the VM's `.env` with `set-env-key.sh` from the repository secret of that name, in the same step as `AI_KEY_ENCRYPTION_KEYS` (before the Preflight step), and only when the secret is not empty; an empty secret leaves chat off on the live copy.

## Summary

- One new `chatbot` container behind Caddy on `/chat/*`, with a private port for health, metrics and deliveries.
- One additive migration; no new secret beyond setting the existing chatbot token.
