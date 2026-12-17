# Code Generation Plan — u16-chat-assistant

## Summary

- Builds: the Slack and Teams chat assistant: a new `chatbot` service (webhooks, signature checks, two-step answers, private replies, gap buttons, notification delivery), the `api` chat routes and key storage, the `notification.deliver` job, chat metrics and alerts, and the Chat apps settings
- Touches: new `chatbot/` workspace and `db/src/migrations/0027_chat_assistant.ts`; `api/src/chat/` (new), `api/src/notifications/`, `api/src/freshness/emails.ts`, `api/src/access/`, `api/src/alerts.ts`, `api/src/routes/u2.ts`, `db/src/queues.ts`, `worker/src/`, `web/src/screens/settings/`, compose, Caddy, Dockerfiles, workflows, `test/load/`, `e2e/`, `deploy/`, the API description and contract summary
- Tests: about 115, written first: ~10 database, ~12 data access, ~45 business logic (signatures, routing, two steps, budgets, privacy, delivery), ~35 API and webhook routes (roles, isolation, refusals), ~12 web with an accessibility check, one end-to-end file and one load scenario
- Adds: 1 data-model element no requirement asks for: `display_name` on a chat workspace link; see Assumptions

Stories: US4.2 (AC4.2.1 to AC4.2.3), US4.3 (AC4.3.1 to AC4.3.3), US4.4 (AC4.4.1, AC4.4.3; AC4.4.2 is U6's), US4.5 (AC4.5.1, AC4.5.2), US4.6 (AC4.6.1 to AC4.6.3), US5.2 AC5.2.1 (chat part, for people who have used the bot).

Test command (all steps): `export PATH="$HOME/.docker/bin:$PATH" && npx vitest run --coverage.enabled=false u16.test` (brownfield; Step 2 adds the `chatbot` workspace to the runner).

## Assumptions

- `display_name` on a chat workspace link: Teams has no workspace name to read back, so the Admin names it; shown in Settings only.
- Official libraries: `botbuilder` (Microsoft Bot Framework SDK) for Teams token checks and replies; Slack uses `node:crypto` HMAC plus plain `fetch` to the Web API (SD3, tech-stack decisions). Versions are checked against current docs when installed.

## Steps

### Step 1: Project structure
- [ ] `chatbot/` workspace: `package.json` (`@ce/chatbot`), `tsconfig.json`, `src/main.ts` (Fastify on `PORT` and `PRIVATE_PORT`), `Dockerfile` (`node:26-bookworm-slim`, non-root); root `package.json` workspaces gain `chatbot`; every Dockerfile that copies workspace `package.json` files gains `COPY chatbot/package.json chatbot/`. Configuration read from the environment (`API_INTERNAL_URL`, `SYSTEM_TOKEN_CHATBOT`, `SLACK_API_URL`, `CHAT_ALLOW_TEST_HOSTS`, `NODE_ENV`), refusing start-up with test hosts in production (SD8).

### Step 2: Runner check
- [ ] Add `chatbot` to the Vitest workspace projects; run the unit command with no `u16` files and confirm Vitest starts and reports no tests.

### Step 3: Database (Red, Green, Refactor) — entities.md; BR5, BR6
- [ ] Red: `db/test/migrations/chat.u16.test.ts`: migration 0027 adds `sealed_credentials`, `display_name`, `status` (active/failing) to `chat_workspace_links`; `dm_reference` to `chat_identity_links`; `chat` (default true) to notification preferences; `chat_delivered_at` to notifications; kind `chat-app-failing` and subject type `chat-workspace` accepted; one link per (organisation, platform, external workspace); row-level security keeps B out of A's links.
- [ ] Green: `db/src/migrations/0027_chat_assistant.ts`, schema types in `db/src/schema.ts`.
- [ ] Refactor with tests green.

### Step 4: Data access (Red, Green, Refactor) — BR4, BR5, BR6
- [ ] Red: `api/test/chat/repo.u16.test.ts`: create, replace keys, list, remove links; look up a link by organisation address and platform (system role); record and read a person's direct-message reference; mark a notification chat-delivered once (a second mark does nothing); read a notification for its recipient only.
- [ ] Green: `api/src/chat/repo.ts`; keys sealed with the keyring bound to `{ organisationId, credentialId: linkId }` (SD4).
- [ ] Refactor.

### Step 5: Business logic in the `api` (Red, Green, Refactor) — BR5.1 to BR5.7, BR6.1 to BR6.5
- [ ] Red: `api/test/chat/services.u16.test.ts`: Slack keys checked with `auth.test` (stand-in) and the workspace id taken from it; Teams keys checked by fetching a token, tenant id kept; bad keys refused with a field error; replacing keys keeps the link id; removing a link clears its identities; `notify` publishes `notification.deliver` (`idempotencyKey: chat:<id>`) only when the person chose chat for that kind and has a direct-message reference; `freshness/emails.ts` does the same for stale reminders; with `SYSTEM_TOKEN_CHATBOT` unset nothing is published.
- [ ] Green: `api/src/chat/services.ts`, additions to `api/src/notifications/notify.ts` and `api/src/freshness/emails.ts`; `notification.deliver` in `JOB_TYPES` and `QUEUE_OPTIONS` (`retryLimit: 2`, `retryDelay: 30`, `retryBackoff: true`) in `db/src/queues.ts`.
- [ ] Refactor.

### Step 6: `chatbot` signature checks and organisation lookup (Red, Green, Refactor) — SD1 to SD3, BR1.1, BR1.3, BR5.4, BR5.5
- [ ] Red: `chatbot/test/verify.u16.test.ts`: Slack HMAC over `v0:timestamp:body` accepted only with a matching secret and a timestamp within 5 minutes; wrong secret, old timestamp, wrong `team_id`, unknown address → `401`; two links sharing a secret pick the one whose `team_id` matches; `url_verification` answered on signature alone; Teams token checked through the SDK with the link chosen by tenant, `serviceUrl` must be `https` and match the token claim; duplicate `event_id` / activity `id` dropped; key cache bounded at 10,000 with a 1-minute negative cache; lookups capped at 600 a minute.
- [ ] Green: `chatbot/src/verify/slack.ts`, `chatbot/src/verify/teams.ts`, `chatbot/src/keys.ts`, `chatbot/src/dedupe.ts`.
- [ ] Refactor.

### Step 7: `chatbot` two-step answers and private replies (Red, Green, Refactor) — BR1.2, BR1.4, BR1.5, BR2.1 to BR2.7, BR4.1 to BR4.4, PD1, PD2, SD6
- [ ] Red: `chatbot/test/answer.u16.test.ts` and `chatbot/test/reply.u16.test.ts` (stand-in `api` and platforms): step 1 posts the best match with owner, last reviewed and link; stale items say when last reviewed, fresh ones say nothing (AC4.5.1, AC4.5.2); step 2 posts the AI answer under it; no match → says so with gap buttons; `api` down → "can't answer right now" (AC4.2.3, AC4.3.3); unmatched person → told to get an account, nothing searched (AC4.6.2); deactivated → nothing (AC4.6.3); questions over 1,500 characters refused; the 4.5 s budget skips to step 2 when spent and counts the miss; identity refresh runs before the search; queue full (50 running, 200 waiting) → "busy"; channel questions reply only to the asker (Slack ephemeral; Teams one-to-one chat plus the neutral note); a failed Slack ephemeral reply falls back to a direct message, never the channel; Slack and Teams carry the same answer content (AC4.3.2).
- [ ] Green: `chatbot/src/answer.ts`, `chatbot/src/reply/` (the only module allowed to post; ESLint `no-restricted-imports` rule), `chatbot/src/api-client.ts` (acting as the matched person), `chatbot/src/queue.ts`.
- [ ] Refactor.

### Step 8: Gap buttons (Red, Green, Refactor) — BR3.1 to BR3.3, SD6
- [ ] Red: `chatbot/test/gap.u16.test.ts`: "Raise a gap" by the asker creates a gap request with the question and nearest item (AC4.4.1); by anyone else → refused, nothing created; "No thanks" creates nothing (AC4.4.3); the Slack follow-up replaces the private reply with `response_type: ephemeral`, `replace_original: true`.
- [ ] Green: `chatbot/src/gap.ts`, Slack interactions and Teams card actions wired to it.
- [ ] Refactor.

### Step 9: Notification delivery (Red, Green, Refactor) — BR6, RD2, SD5, NFR10.3
- [ ] Red: `chatbot/test/deliver.u16.test.ts` and `worker/test/chat-deliver.u16.test.ts`: private `POST /internal/deliveries` refuses a body carrying text (`422`), reads the notification from the `api`, sends it by direct message and marks it delivered (`200`); already delivered or reference gone → `410`; platform error or `429` → `503`; a second delivery of the same notification in flight → `503`; the worker job completes on `200`/`410` and throws on `503` or a 30 s timeout.
- [ ] Green: `chatbot/src/deliver.ts`, `worker/src/chat-deliver.ts` (registered handler, `CHATBOT_INTERNAL_URL`).
- [ ] Refactor.

### Step 10: Observability (Red, Green, Refactor) — OD1 to OD3, NFR13
- [ ] Red: `chatbot/test/metrics.u16.test.ts`, `api/test/chat/observations.u16.test.ts`, `api/test/alerts.u16.test.ts`: reports every 15 s with `copyId` and `sequence`; a repeated sequence is ignored; an invalid report (unknown name or label, over 100 series, negative or over 100,000, duration outside 0 to 60 s) is refused whole; the five alerts fire and stay quiet at their thresholds and minimum counts; `chat_reports_missing` after 2 minutes without a report once one was received; no label carries an id.
- [ ] Green: `chatbot/src/metrics.ts`, `api/src/chat/observations.ts`, additions to `api/src/metrics.ts` and `api/src/alerts.ts`.
- [ ] Refactor.

### Step 11: API routes (Red, Green, Refactor) — functional-spec routes; NFR5, NFR9, NFR14
- [ ] Red: `api/test/routes/chat.u16.test.ts` and `api/test/isolation/isolation.u16.test.ts`: Admin-only `POST/GET /chat-workspaces`, `PUT /chat-workspaces/{id}/credentials`, `DELETE /chat-workspaces/{id}` (others `403`; keys never returned); internal `by-address`, `identities`, `notifications/{id}`, `chat-delivered`, `workspaces/{id}/health`, `observations` accept only the chatbot token on the internal address; `notification.deliver` with B's job against A's notification → `404`, nothing sent; Settings reports whether chat is switched on.
- [ ] Green: `api/src/chat/routes.ts`, route classes in `api/src/access/`, the `POST /chat-workspaces` body change in `api/src/routes/u2.ts`, `api/openapi/v1.yaml`, `scripts/check-isolation.ts` entries.
- [ ] Refactor.

### Step 12: Webhook routes in `chatbot` (Red, Green, Refactor) — NFR2.3, NFR5.10, RD6
- [ ] Red: `chatbot/test/routes.u16.test.ts`: `/chat/slack/events`, `/chat/slack/interactions`, `/chat/teams/messages` acknowledge within 1 s and work afterwards; body over 1 MB → `413`; `/chat/health` answers `200` (`{"chat":"off"}` with no token), `503` when the `api` is unreachable; `/health` and `/metrics` only on the private port; with chat off every other `/chat/*` path → `404`.
- [ ] Green: `chatbot/src/routes.ts`, `chatbot/src/main.ts` wiring, clean shutdown.
- [ ] Refactor.

### Step 13: Settings → Chat apps and the Chat column (Red, Green, Refactor) — BR5.1, BR6.4
- [ ] Red: `web/test/screens/settings/chat-apps.u16.test.tsx` and `notifications-chat.u16.test.tsx`: Admins add a Slack app (bot token, signing secret) or Teams app (app id, password, tenant id, display name), see the events address to copy and the app description to download; keys never shown again; replace keys; remove with confirmation; failing status shown; "Chat is not switched on" when off; the Chat column toggles per kind; axe finds no problems in each state.
- [ ] Green: `web/src/screens/settings/ChatAppsTab.tsx`, the Chat column in the notifications tab.
- [ ] Refactor.

### Step 14: Environment and build configuration — infrastructure-specification, cicd-pipeline
- [ ] `compose.yaml` `chatbot` service (ports, env, health check, `mem_limit: 256m`, `logging: *logging`); `worker` gains `CHATBOT_INTERNAL_URL`; `deploy/caddy-routes.caddy` `/chat/*` route; `compose.chat-test.yaml` with `slack-stub` (`e2e/stubs/slack-stub.ts`); `.github/workflows/ci.yml` (six images, `COMPOSE_FILE` with the test override in both end-to-end shapes, rollback rehearsal with `chatbot`, new `load-u16` job), `deploy.yml` (publish, key step before Preflight skipped when empty, `/chat/health` check, rollback), `release.yml` (tag `chatbot`), `uptime.yml` (second probe); `.env.example` comment.

### Step 15: Load scenario — PD5
- [ ] `test/load/u16.load.ts` and `test/load/u16-paths.txt`: 50 questions a minute for 2 minutes across 20 users against 10,000 items; step-1 p95 < 5 s, acknowledgement p99 < 1 s, no `error` outcomes, memory under 150 MB and CPU under 5% of a core from the `chatbot`'s `/metrics`.

### Step 16: End-to-end — cicd-pipeline
- [ ] `e2e/w-chat-assistant.u16.test.ts` (both shapes): link the stub workspace through `/v1/chat-workspaces`, ask a question signed like Slack, step 1 within 5 s as a private reply, raise a gap, the gap appears for Approvers, remove the link.

### Step 17: Documentation and traceability
- [ ] `deploy/README.md` "Chat apps (U16)" (turning chat on, creating the Slack and Teams apps, runbook lines); `deploy/chat/slack-app-manifest.yaml`, `deploy/chat/teams-app/manifest.json`, `deploy/chat/CHECKLIST.md` (manual real-platform check); contract summary (C6 routes); `code-summary.md`; `traceability.json`.

### Step 18: Full unit check
- [ ] Lint, typecheck, the unit command, and the existing tests this unit touches (`u2.test`, `u14.test`, notification and freshness tests) all green.

## Story traceability

| Story / AC | Steps |
|---|---|
| US4.2 AC4.2.1 | 7, 12, 15, 16 |
| US4.2 AC4.2.2 | 7, 11 |
| US4.2 AC4.2.3 | 7 |
| US4.3 AC4.3.1 | 7 |
| US4.3 AC4.3.2 | 7 |
| US4.3 AC4.3.3 | 7 |
| US4.4 AC4.4.1 | 7, 8, 16 |
| US4.4 AC4.4.3 | 8 |
| US4.5 AC4.5.1 | 7 |
| US4.5 AC4.5.2 | 7 |
| US4.6 AC4.6.1 | 7, 11 |
| US4.6 AC4.6.2 | 7 |
| US4.6 AC4.6.3 | 7 |
| US5.2 AC5.2.1 (chat part) | 5, 9, 13 |

## Testing Contract

```json
{
  "version": 1,
  "methodology": "tdd",
  "source": "team",
  "ordering": "For each testable layer, write a failing test first, then write the smallest code that makes it pass, then refactor with the tests green before moving on.",
  "scope": "mvp",
  "test_strategy": "standard",
  "project_type": "greenfield",
  "applicable_notes": [
    {
      "layer": "org",
      "text": "We treat tests as a first-class deliverable in every Bolt. The specific\nmethodology (TDD, BDD, ATDD, or classic test-after) is affirmed at\npractices-discovery and recorded in `team.md` under this heading with explicit\n`Methodology` and `Ordering` fields; Code Generation resolves those fields\nindependently from coverage, tooling, and scope notes.\n\nWhen no posture has been affirmed, our default per scope is:\n- **Methodology**: test-after\n- **Ordering**: implement each applicable testable layer, then write and run\n  that layer's tests.\n- `mvp`, `enterprise`, `feature`, `infra` add an 80% line-coverage\n  floor and CI execution before merge.\n- `bugfix`, `security-patch` add a targeted regression for the specific\n  bug/vulnerability and require the existing suite to remain green.\n- `express` uses the Minimal strategy: requirement-driven unit tests (one per\n  requirement, with a happy-path floor per component); existing tests remain\n  green.\n- `poc`, `refactor`, `workshop`, `classic` add no extra new-test floor and require the\n  existing suite to remain green.\n\nThe active `Test Strategy` still applies in every scope and determines test\nvolume/types. Scope floors are additive; they never reduce or replace the\nselected strategy.\n\nBuild and Test verifies defined coverage floors and affirmed quality targets;\nthey may not be weakened to make a step pass.\n\nAffirm a stricter posture in `team.md` if the team commits to one."
    },
    {
      "layer": "team",
      "text": "We write tests first. For every piece of work, the failing test comes before\nthe code that makes it pass.\n\n- **Methodology**: tdd\n- **Methodology evidence**: The team chose \"tests first (TDD): write the test,\n  then the code that passes it\" in the practices interview (Q3) and confirmed\n  it in the summary.\n- **Ordering**: For each testable layer, write a failing test first, then write\n  the smallest code that makes it pass, then refactor with the tests green\n  before moving on.\n- **Coverage floor**: at least 80% line coverage.\n- **CI**: the tests run in CI on every change; a failing test blocks the merge.\n- **Languages**: the rules apply equally to TypeScript and Rust code.\n- **Not allowed**: tests that pass whatever the code does.\n- **Tooling (suggestion only, not yet chosen)**: Vitest for TypeScript and\n  `cargo test` for Rust; the final choice is made with the tech stack."
    }
  ],
  "obligations": {
    "strategy": "standard",
    "strategy_volume": [
      "Five to eight tests per component.",
      "Unit tests plus integration tests for key boundaries.",
      "Add E2E, performance, or security tests when requirements demand them."
    ],
    "scope_floor": [
      "Meet an 80% line-coverage floor.",
      "Run the selected tests in CI before merge."
    ],
    "combination_rule": "Apply every selected-strategy obligation and every scope-floor obligation; neither replaces the other, and a targeted scope regression may add the narrowest necessary test type beyond the strategy default."
  },
  "plan_profile": {
    "methodology": "tdd",
    "runner_step": "Bootstrap the minimal test runner/configuration and record the exact unit-scoped command.",
    "runner_ready_before_first_test": true,
    "testable_layers": [
      "Data model / database behavior",
      "Repository / data access",
      "Business logic",
      "API / endpoint",
      "Frontend behavior"
    ],
    "steps": [
      "Project structure and production configuration skeleton.",
      "Bootstrap the minimal test runner/configuration and record the exact unit-scoped command.",
      "Data model / database behavior - Red: write the failing tests and record the failing command output.",
      "Data model / database behavior - Green: implement only enough behavior to pass.",
      "Data model / database behavior - Refactor: improve the implementation while tests stay green.",
      "Repository / data access - Red: write the failing tests and record the failing command output.",
      "Repository / data access - Green: implement only enough behavior to pass.",
      "Repository / data access - Refactor: improve the implementation while tests stay green.",
      "Business logic - Red: write the failing tests and record the failing command output.",
      "Business logic - Green: implement only enough behavior to pass.",
      "Business logic - Refactor: improve the implementation while tests stay green.",
      "API / endpoint - Red: write the failing tests and record the failing command output.",
      "API / endpoint - Green: implement only enough behavior to pass.",
      "API / endpoint - Refactor: improve the implementation while tests stay green.",
      "Frontend behavior - Red: write the failing tests and record the failing command output.",
      "Frontend behavior - Green: implement only enough behavior to pass.",
      "Frontend behavior - Refactor: improve the implementation while tests stay green.",
      "Environment/build configuration.",
      "Documentation and traceability."
    ]
  },
  "input_sha256": "sha256:4232200055261e476dfc540400b6618e7b87dc3265c0b469380d0545ccd3cfdb",
  "contract_sha256": "sha256:fb0bd51ccf810376990d1c04c1e9d9aaadfab99ac6a76ee650436c1e4ba5d355"
}
```
