# Unit Test Instructions — u16-chat-assistant

## Framework

Vitest (already configured; Step 2 adds the `chatbot` workspace project), Testcontainers Postgres for integration tests (Docker needed), Testing Library and axe for web tests. New dependency: `botbuilder` in `chatbot` (Teams).

## Run this unit's tests

```bash
export PATH="$HOME/.docker/bin:$PATH" && npx vitest run --coverage.enabled=false u16.test
```

This runs only files named `*.u16.test.ts` / `*.u16.test.tsx`: `db/test/migrations/chat.u16.test.ts`, `api/test/chat/repo.u16.test.ts`, `api/test/chat/services.u16.test.ts`, `api/test/chat/observations.u16.test.ts`, `api/test/alerts.u16.test.ts`, `api/test/routes/chat.u16.test.ts`, `api/test/isolation/isolation.u16.test.ts`, `chatbot/test/verify.u16.test.ts`, `chatbot/test/answer.u16.test.ts`, `chatbot/test/reply.u16.test.ts`, `chatbot/test/gap.u16.test.ts`, `chatbot/test/deliver.u16.test.ts`, `chatbot/test/metrics.u16.test.ts`, `chatbot/test/routes.u16.test.ts`, `worker/test/chat-deliver.u16.test.ts`, `web/test/screens/settings/chat-apps.u16.test.tsx`, `web/test/screens/settings/notifications-chat.u16.test.tsx`.

Existing tests this unit changes and must keep green (run separately):

```bash
export PATH="$HOME/.docker/bin:$PATH" && npx vitest run --coverage.enabled=false u2.test u14.test notify freshness
```

End-to-end (needs the running stack with `compose.chat-test.yaml`; runs in CI): `npx vitest run --coverage.enabled=false e2e/w-chat-assistant.u16.test.ts`. Load (CI job `load-u16`): `npx vitest run --coverage.enabled=false test/load/u16.load.ts`.

## Coverage

The 80% line-coverage floor is set for the whole project; Build and Test checks it on the full suite. This unit's command turns coverage off, so it never fails on that threshold.

## Mocking and stubbing

- Slack: a stand-in Web API server (Fastify on a random port) recording calls; events signed in tests with a known secret through the same HMAC helper the code uses.
- Teams: a stand-in Bot Connector and token issuer; the SDK pointed at it through `CHAT_ALLOW_TEST_HOSTS=1` (refused in production).
- `api` from `chatbot` tests: a stand-in recording requests (step budgets tested with delayed answers); the real `api` in `api/` integration tests.
- AI: the existing fake gateway used by U14 tests.
- Time: Vitest fake timers for timestamps, budgets, report intervals and alert windows.

## Test data

Each integration file creates its own organisations (A and B), users of each role, chat workspace links and identity links through existing seed helpers; no shared state between files; no real organisation content or real keys (random test secrets only).
