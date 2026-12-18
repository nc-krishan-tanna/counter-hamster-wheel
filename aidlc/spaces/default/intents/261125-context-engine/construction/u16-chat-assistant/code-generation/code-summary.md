# U16 Chat assistant: code summary

## Files created
- `chatbot/` (new service): `src/` (app, routes, answer, gap, deliver, keys, dedupe, queue, metrics, config, api-client, content, http, types, `verify/slack.ts`, `verify/teams.ts`, `reply/{index,slack,teams}.ts`), `test/` (answer, deliver, gap, metrics, reply, routes, verify), `Dockerfile`, `package.json`, `tsconfig.json`.
- `api/src/chat/`: `routes.ts`, `services.ts`, `repo.ts`, `observations.ts`, `platform-check.ts`.
- `api/test/chat/` (observations, repo, services), `api/test/routes/chat.u16.test.ts`, `api/test/alerts.u16.test.ts`, `api/test/isolation/isolation.u16.test.ts`.
- `db/src/migrations/0027_chat_assistant.ts`, `db/test/migrations/chat.u16.test.ts`.
- `worker/src/chat-deliver.ts`, `worker/test/chat-deliver.u16.test.ts`.
- `web/src/screens/settings/ChatAppsTab.tsx`, `web/test/screens/settings/chat-apps.u16.test.tsx`, `web/test/screens/notifications-chat.u16.test.tsx`.
- `deploy/chat/` (CHECKLIST.md, slack-app-manifest.yaml, teams-app/), `compose.chat-test.yaml`, `e2e/stubs/slack-stub.ts`, `e2e/w-chat-assistant.u16.test.ts`, `test/load/u16.load.ts`, `test/load/u16-paths.txt`.

## Files modified
- API: `app.ts`, `main.ts`, `alerts.ts`, `metrics.ts`, `domain/errors.ts`, `access/pipeline.ts`, `identity/index.ts`, `routes/u2.ts`, `u2-operations.ts`, `tenancy/{index,services,system-db}.ts`, `freshness/{daily-check,emails}.ts`, `notifications/{email-message,inbox,index,notify,repo,routes}.ts`, `openapi/v1.yaml`, `openapi/breaking-ignore.txt`, `Dockerfile`.
- DB and worker: `db/src/{migrate,queues,schema}.ts`, `db/Dockerfile`, `worker/src/main.ts`, `worker/Dockerfile`.
- Web: `NotificationSettings.tsx`, `SettingsPage.tsx`, `web/Dockerfile`.
- Build, CI and deploy: `compose.yaml`, `deploy/{README.md,caddy-routes.caddy}`, `.env.example`, `.github/workflows/{ci,deploy,release,uptime}.yml`, `package.json`, `package-lock.json`, `eslint.config.js`, `vitest.config.ts`, `scripts/check-isolation.ts`.
- Existing tests updated for the new routes and fields: `api/test/http/{identity-routes.u2,pipeline.u2,u2-harness}`, `api/test/isolation/{isolation.u2,isolation.u7}.test.ts` (u7 now expects the new `chat` preference field), `api/test/notifications/*`, `db/test/grants.u2.test.ts`, `scripts/test/check-isolation.u2.test.ts`.

## Key decisions
- A separate `chatbot` container holds no data. It verifies inbound Slack/Teams requests, finds the organisation from the request address, and calls the `api` as the matched person (`X-Acting-Chat-Identity`).
- Answers come in two steps: closest approved item within the 4.5 s budget, then the AI answer. Channel replies are private (Slack ephemeral; Teams one-to-one plus a neutral note).
- Keys are sealed with the existing keyring. Public routes never return them, and the key lookup is reachable only on the internal address with the chatbot system token.
- Chat notifications go through the `notification.deliver` job in the worker, which calls the chatbot `/internal/deliveries`. It succeeds on 200 or 410 and is retried on 503, a timeout or no answer.
- The chatbot reports counters to the `api` with a per-copy sequence number, and `api` alerts are built on them.
- Gap requests reuse the existing `POST /gap-requests`, and the unowned-item list for Approvers is U6's (AC4.4.2).

## Test coverage
- Unit and integration: 121 u16 api/db/chatbot tests earlier in the build, plus 15 web tests and the load scenario (`test/load/u16.load.ts`).
- Full run: 2696 passing, 93.75% lines and 81.86% branches repo-wide; `chatbot/src` about 87% lines.
- Traceability: all 73 upstream IDs map to a file (see `traceability.json`).

## Written but not executed
- `e2e/w-chat-assistant.u16.test.ts`: needs the full stack and would collide with the running stack on ports 80 and 443.
- CI workflow changes were only parse-checked.
- Real Slack and Teams: only through the manual `deploy/chat/CHECKLIST.md`.
- The oasdiff check was not re-run after adding the breaking-ignore line for `POST /chat-workspaces`.

## Deviations from the plan
- The `reply/` folder is used instead of `platforms/`.
- Teams replies use plain HTTP. `botbuilder` is used only to validate inbound tokens.
- Observation reports carry fixed fields only.
- The Slack stub shares the chatbot's network through `network_mode` in `compose.chat-test.yaml`.
- Worker `CHATBOT_INTERNAL_URL` defaults to `http://chatbot:3101`.
- The web "chat not switched on" message uses the install-wide `chatAvailable`, not a per-person flag. The per-person "Message the bot once in Slack or Teams to turn this on." hint (BR6.1) is not built, because the API exposes no per-person direct-message state. The Chat switch is shown and works.
- The Slack manifest is generated in the browser.
- The replace-keys dialog omits the Teams tenant id and display name.
- Teams icons `color.png` and `outline.png` are missing (binary files), so they must be added before the Teams app package is built.
- NFR10.5 is Deferred: the `chat_event_abandoned` and `chat_event_duplicate` log lines are not built (the chatbot runs with logging off). Only statelessness holds.
- BR6.1 is Deferred in traceability for the same reason as the hint above.
- BR4.6 is U2's rule (`u2-identity-admin`), marked N/A. U16 only records chat identities.

## Review 1 fixes (R-01 to R-03)
- R-01: `PUT /chat-workspaces/{id}/credentials` now needs the link platform's full key set (Slack `botToken` and `signingSecret`; Teams `appId` and `appPassword`) and refuses empty or other-platform fields with 422. `verifySlack` skips links without a signing secret and `verifyTeams` refuses links without app id or password. Tests: `api/test/routes/chat.u16.test.ts`, `chatbot/test/verify.u16.test.ts`.
- R-02: `db/src/reseal-ai-keys.ts` now re-seals `chat_workspace_links.sealed_credentials` (bound to organisation and link id). Test: `db/test/ingestion-schema.u8.test.ts`.
- R-03: traceability re-graded as above. NFR4.1 and NFR4.2 point at `test/load/u16.load.ts`, which was run twice and passed (p95 0.11 s, ack p99 0.005 s, 100 MB, 1.85% core).

## Risks
- `botbuilder@4.23.3` brings 8 transitive npm vulnerabilities that have not been triaged.
- Context7 was unavailable, so `botbuilder` usage comes from its type definitions.
- The README UI labels should be checked against the built screens.
