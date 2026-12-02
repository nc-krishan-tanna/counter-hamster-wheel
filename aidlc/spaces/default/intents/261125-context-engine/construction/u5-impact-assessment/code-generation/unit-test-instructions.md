# Unit Test Instructions — U5 impact assessment

## Framework and configuration

- Vitest with V8 coverage, root `vitest.config.ts` (U1): projects `db`, `api`, `worker`, `scripts` (node) and `web` (jsdom). U5 adds no runner configuration.
- Integration tests use a real PostgreSQL 16 from `@testcontainers/postgresql` (`test/postgres.ts`). Docker must be running. The database is never mocked.
- The AI model is never called. U4's `test/stub-model-provider.ts` is reused, with a scripted-reply mode added in plan Step 2.
- Prerequisites: Node.js (`.nvmrc`), `npm ci` at the repository root, Docker running.

## Running this unit's tests

Every U5 test file is named `*.u5.test.ts`. From the repository root:

```bash
npx vitest run --coverage.enabled=false u5.test
```

Its exit code is the test result. It runs from Step 2 of the plan, before the first Red step.

The end-to-end check (`e2e/w-assessment.u5.test.ts`) runs with the recorded Construction Verification Command, which runs every file in `e2e/`.

## Expected coverage targets

- The project floor is 80% line coverage, overall and in `api` (team Testing Contract). Build and Test measures it on the full suite; the command above does not judge it, and the threshold is never lowered.
- Test volume (Standard strategy): five to eight tests per component (schema, repository, blast radius, candidates, risk, assess, hidden instructions, settings service, routes), plus one isolation test per new route. About 60 tests.

## Mocking and stubbing

- Database: never mocked; U3's real reader runs against seeded items and links.
- AI model: U4's stub provider only, in honest mode (finds a seeded contradiction from the prompt) or scripted mode (returns a fixed reply, used to imitate a model that obeys a hidden instruction or names an unsent item). No real provider and no real key.
- Time: the 40-second deadline and `assessedAt` are passed in as options or read through an injected clock, so tests use short deadlines without waiting.
- No test passes whatever the code does (team rule).

## Test data

- Two organisations (`acme`, `globex`) from the existing test seed, each with an Admin, an Approver, a Contributor and a Reader.
- Each test file creates its own items and links inside its organisation through U3's writer: the AC2.9.1 rule with 2 processes, 1 system and 1 decision; the AC2.10.1 discount rules (15% approved, 20% proposed, not linked); a context with its own approval rule and one with an inherited rule; items whose content carries the hidden instructions.
- Risk settings are created and removed per test; none are seeded.
