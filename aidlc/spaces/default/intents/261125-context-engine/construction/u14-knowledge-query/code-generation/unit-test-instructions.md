# Unit Test Instructions — U14 knowledge query

## Framework and configuration

- Vitest with V8 coverage, root `vitest.config.ts` (U1): projects `db`, `api`, `worker`, `scripts` (node) and `web` (jsdom). U14 adds no runner configuration.
- Integration tests use a real PostgreSQL 16 from `@testcontainers/postgresql` (`test/postgres.ts`). Docker must be running (`~/.docker/bin` on `PATH`). The database is never mocked.
- The AI model is never called. U4's `test/stub-model-provider.ts` is reused in its scripted mode, with a per-task delay added in plan Step 2 if it has none.
- Prerequisites: Node.js (`.nvmrc`), `npm ci` at the repository root, Docker running.

## Running this unit's tests

Every U14 test file is named `*.u14.test.ts`. From the repository root:

```bash
npx vitest run --coverage.enabled=false u14.test
```

Its exit code is the test result. It runs from Step 2 of the plan, before the first Red step.

The end-to-end check (`e2e/w-knowledge-query.u14.test.ts`) runs with the recorded Construction Verification Command, which runs every file in `e2e/`.

The U4 gateway and U6 draft tests must stay green after the additive changes in plan Steps 3 to 5; they are run with:

```bash
npx vitest run --coverage.enabled=false api/test/ai-gateway api/test/proposals
```

## Expected coverage targets

- The project floor is 80% line coverage, overall and in `api` (team Testing Contract). Build and Test measures it on the full suite; the commands above do not judge it, and the threshold is never lowered.
- Test volume (Standard strategy): five to eight tests per component (AI pool and draft split, schema, repository, deadline and search, answer, conversation, life summary and settings, expiry, routes), plus one isolation test per new route and table, the prompt-injection suite and the log check. About 70 tests.

## Mocking and stubbing

- Database: never mocked; U3's real reader and search, U5's real assessment and U6's real drafts run against seeded items.
- AI model: U4's stub provider only, scripted per task: fixed search words, an answer citing a sent item, an answer citing an unsent item (hidden instruction obeyed), a "no item answers" judgement, invalid output, a delay past each budget, and `not-configured`. No real provider and no real key.
- Time: retention, the request deadline and the expiry timer read an injected clock, so tests move days on without waiting.
- Rate limit: the shared `rate_limit_counters` table, with the window fixed by the injected clock.
- No test passes whatever the code does (team rule).

## Test data

- Two organisations (`acme`, `globex`) from the existing test seed, each with an Admin, an Approver, a Contributor and a Reader, plus a service account and a matched, an unmatched and a deactivated chat identity.
- Each test file creates its own items through U3's writer: an approved rule with owner and source, a stale item, an item with an open proposal, an item above the Reader's role, items whose content carries hidden instructions, and an item with several versions, a confirmation and an owner change for life summaries.
- Conversations, messages, summaries and settings are created per test and removed after; none are seeded.
