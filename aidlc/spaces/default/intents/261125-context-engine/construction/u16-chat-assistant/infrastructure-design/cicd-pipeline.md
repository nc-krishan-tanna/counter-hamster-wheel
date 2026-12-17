# CI/CD Pipeline — u16-chat-assistant

Upstream: `nfr-design/performance-design.md` (PD5), `nfr-design/security-design.md` (SD8), `nfr-requirements/tech-stack-decisions.md` (Q1 answer A), `infrastructure-specification.md`. Existing workflows: `.github/workflows/ci.yml`, `deploy.yml`, `release.yml`, `uptime.yml`.

| Workflow / job | Change |
|---|---|
| `ci.yml` `checks` | `chatbot` joins the npm workspaces, so lint, typecheck, unit and integration tests and the 80% coverage floor include it; `*.u16.test.ts` picked up by name; `scripts/check-isolation.ts` requires the new routes, the webhook paths and `notification.deliver` |
| `ci.yml` `load-u16` (new) | Like `load-u3`: runs `test/load/u16.load.ts` when a path in `test/load/u16-paths.txt` changes (`chatbot/**`, `api/src/chat/**`, `api/src/query/**`, `db/src/queues.ts`); a missed target fails the job |
| `ci.yml` end-to-end | Step 8 builds six images (`docker compose build` now includes `chatbot`); new `e2e/w-chat-assistant.u16.test.ts` in both shapes. A new override file `compose.chat-test.yaml`, added with `-f` to every compose call in the end-to-end job in both shapes (`up`, `restart`, `up -d --wait`, `cp`, `logs`, `stop`, `down -v`; the job sets `COMPOSE_FILE` once per shape so no call can miss it), adds a `slack-stub` service (`node:26-bookworm-slim` running `e2e/stubs/slack-stub.ts`, mounted read-only, on the same networks as `chatbot`, port 4000 published on `127.0.0.1` for the test to read the recorded calls) and sets, for `chatbot` only, `CHATBOT_NODE_ENV=test`, `CHAT_ALLOW_TEST_HOSTS=1` and `SLACK_API_URL=http://slack-stub:4000/api`, so the start-up refusal (production plus test hosts) never triggers in CI and never in a real install. The test signs Slack events itself with the signing secret it used to link the stub workspace and posts them over Caddy (`https://acme.localhost/chat/slack/events`). It links a test workspace through `/v1/chat-workspaces`, asks a question, checks step 1 within 5 s and a private reply, raises a gap, checks the gap appears for Approvers, and removes the link. Teams is covered by unit and integration tests with a stand-in only |
| `deploy.yml` | Publishes the `chatbot` image with the others (loop `for name in api worker migrate chatbot`); writes `SYSTEM_TOKEN_CHATBOT` into the VM's `.env` from the repository secret in the key-writing step before Preflight, skipped when the secret is empty; the post-deploy check also probes `/chat/health` (`200` with chat on or off). The rollback step restarts `web api worker chatbot` on the previous tag; when the previous tag has no `chatbot` image (the first U16 deploy), it runs `docker compose stop chatbot` instead |
| `release.yml` | Tags `chatbot` with the version (loop gains `chatbot`) |
| `uptime.yml` | Second probe (monitoring design) |
| Real-platform check (Q1) | Not in CI: `deploy/chat/CHECKLIST.md` lists the manual steps on the Slack test workspace (and Teams when the tenant exists), run before U16's checkpoint; the result is recorded in the unit's code summary |

Rollback rehearsal in CI: re-tags `chatbot` from main's images with `api` and `worker` when main has a `chatbot` image; until then (the first U16 change) it stops `chatbot`, matching `deploy.yml`'s skip rule. The migration is additive; the previous `api` and `worker` images ignore the new columns.

## Summary

- `chatbot` builds, tests, publishes and releases with the other images; one new load job and one new end-to-end file; a short manual checklist for the real Slack and Teams.
