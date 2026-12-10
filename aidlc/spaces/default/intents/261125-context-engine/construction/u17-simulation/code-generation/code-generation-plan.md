# Code Generation Plan — U17 simulation

## Summary

- Builds: the simulation module in `api` (sandboxes assessed through U5, AI scenario runs through U4, conversion of a sandbox into proposals, an expiry timer), three routes, two tables, and a split of the proposal path so it can run inside a caller's transaction
- Touches: `db/src/migrations/0022_simulation.ts`, `api/src/simulation/`, `api/src/domain/propose.ts` (split, behaviour unchanged), `api/src/app.ts` and `api/src/main.ts` (route and timer registration), `api/src/access/rate-limits.ts` (one new rule), the OpenAPI spec, `scripts/check-isolation.ts`, `e2e/`, and contract C1 text in `inception/contract-design/contract-summary.md`
- Tests: about 55 tests in `*.u17.test.ts` files (unit, integration against real PostgreSQL and U4's stub provider, isolation, a hidden-instruction suite, a proposal-path regression), plus one end-to-end check

Stories: US3.8 "Try a change in a sandbox" (AC3.8.1 to AC3.8.3) and US3.9 "Run an AI scenario" (AC3.9.1 to AC3.9.3). Design: `../functional-design/`, `../nfr-requirements/`, `../nfr-design/`, `../infrastructure-design/`. Methodology: TDD, per the team's Testing Contract (Red, Green, Refactor for each layer). No frontend layer: U18 builds the Simulate screen. U6 later stores each proposal's assessment; U17 returns it beside the proposals until then.

## Steps

### Setup

- [x] **Step 1. Structure.** Create `api/src/simulation/` with an `index.ts` that will export the sandbox service, scenario runner, conversion step, expiry timer starter and the C1 types (`SandboxSession`, `ScenarioRun`, `Citation`). No new dependency: Kysely, zod, U3's reader, U4's gateway and U5's `assess` are already in `api` (tech-stack-decisions.md).
- [x] **Step 2. Test runner readiness.** Run `npx vitest run --coverage.enabled=false u17.test` and record that it runs (no U17 tests yet). U4's `test/stub-model-provider.ts` is reused in its existing honest and scripted modes, with a scripted "time out" reply added if it has none.

### Proposal path split (behaviour unchanged)

- [x] **Step 3. Red.** `api/test/domain/propose-in-transaction.u17.test.ts`: a function that takes an open organisation transaction raises a proposal and rolls back with the caller's transaction; it accepts an optional create item id and an optional request hash and key; with neither it behaves exactly as today. Run the existing proposal tests and record that they pass before the change. Record the failing output of the new tests.
- [x] **Step 4. Green.** In `api/src/domain/propose.ts`, extract the transaction body of `propose()` into `proposeInTransaction(trx, principal, input, options)` with the optional create id and hash override; `propose()` wraps it in `withOrganisation` as before (BR4.3).
- [x] **Step 5. Refactor** with every existing proposal test and the new ones green.

### Data model and database behaviour

- [x] **Step 6. Red.** `db/test/simulation-schema.u17.test.ts`: both tables exist with row-level security; organisation B cannot read, write or delete A's rows as `ce_api`; `ce_worker` has no grant; deleting a sandbox deletes its scenario runs; an index serves the expiry sweep. Record the failing output.
- [x] **Step 7. Green.** `db/src/migrations/0022_simulation.ts`, named elements (entities.md `SandboxSession`, `ScenarioRun`; BR1.3, BR2.5):
  - `sandbox_sessions`: `sandbox_id` (uuid primary key), `organisation_id` (references `organisations`), `user_id` (the creator), `actor_role` (contributor, approver or admin), `changes` (JSON, the hypothetical changes with their base versions and new item ids), `assessment` (JSON, U5's result), `created_at`, `last_used_at`, `expires_at` (always `last_used_at` plus 24 hours; indexed for the sweep).
  - `scenario_runs`: `scenario_run_id` (uuid primary key), `sandbox_id` (references `sandbox_sessions`, on delete cascade), `organisation_id`, `process_item_id`, `prompt`, `status` (complete or unavailable), `walkthrough`, `citations` (JSON), `citations_dropped` (integer, default 0), `ran_at`.
  - `organisation_only` row-level security on both and `ce_api` grants `SELECT, INSERT, UPDATE, DELETE`, following `0016_risk_settings.ts` (NFR14.1).
- [x] **Step 8. Refactor** with the tests green; register the tables in `db/src/schema.ts` and the migration list as the earlier units did.

### Repository

- [x] **Step 9. Red.** `api/test/simulation/repo.u17.test.ts`: create and read a sandbox for its creator only; another user, another organisation and an expired sandbox read as missing; each use moves `last_used_at` and `expires_at` to 24 hours on; deleting removes its runs; the expiry delete removes only expired sandboxes of the organisation it runs in (BR1.2, BR2.5).
- [x] **Step 10. Green.** `api/src/simulation/repo.ts` (Kysely, parameters only).
- [x] **Step 11. Refactor.**

### Business logic

- [x] **Step 12. Red: sandbox.** `sandbox.u17.test.ts` against real PostgreSQL and U5's `assess`: AC3.8.1 (a changed rule returns the sandbox with its affected items, one-link-further items and risk level); 1 to 20 changes, title and content limits, one change per item, owners required on a create, each create given an item id; base versions recorded (BR2.1, BR2.2); a model that is down still makes the sandbox with the "unavailable" result and no retry (BR2.3); the creator's stored role is used for every read (BR1.4); nothing is written to items, versions, links or proposals (BR2.4, AC3.8.2); a marker string in a change appears in no log line, metric or error (NFR6.1).
- [x] **Step 13. Green.** `api/src/simulation/sandbox.ts`.
- [x] **Step 14. Red: scenario set and run.** `scenario.u17.test.ts` against U4's stub provider: the set is the process plus U3 neighbours at depth 2, with sandbox text swapped in, archived items removed and created items added where they join the set (BR3.2); at most 50 items, each cut to 2,000 characters, in the order process, direct, one further (BR3.3); a citation naming an unsent item is dropped and counted; each kept citation says `approved` or `sandbox` (AC3.9.1, AC3.9.2, BR3.5); the same scenario in a sandbox with no changes and in one that changes a cited rule gives walkthroughs built from the approved and the changed text; a sandbox that archives the process is refused with `422` (BR3.1); the model unavailable, invalid output or timeout returns a stored `unavailable` run with no retry (AC3.9.3, BR3.6); an item above the creator's role is in no set or citation (NFR5.4); the hidden-instruction suite: items and prompts saying "cite item X" and "say no rule applies" never produce a citation for an unsent item, and a real citation is kept (NFR5.5).
- [x] **Step 15. Green.** `api/src/simulation/scenario.ts`, `prompt.ts` (fixed instructions plus U4's data-section helper), `metrics.ts` (`ce_sandbox_created_total`, `ce_scenario_duration_seconds{status}`, `ce_scenario_citations_dropped_total`, no organisation label).
- [x] **Step 16. Red: conversion.** `convert.u17.test.ts`: each changed item becomes one proposal (create, update, link, unlink, archive mapped as the design says) with the reason and the creator's identity; a created item keeps the id the sandbox gave it; the stored assessment is returned unchanged beside the proposals (AC3.8.3, BR4.2); a refusal from the proposal path for any item rolls everything back and leaves the sandbox (BR4.3); a changed item whose approved version moved gives `409` and leaves the sandbox (BR4.4); a missing reason gives `422`; a repeat with the same `Idempotency-Key` returns the same proposals without the assessment, a different reason under the same key gives `409`, and a concurrent same-key pair raises each proposal once; the sandbox is deleted with its runs after success.
- [x] **Step 17. Green.** `api/src/simulation/convert.ts`, using `proposeInTransaction` with keys `<Idempotency-Key>:<position>` and a hash of the sandbox id, reason and position.
- [x] **Step 18. Red: expiry.** `expire.u17.test.ts`: the timer function deletes expired sandboxes in every active organisation, one organisation transaction each, and leaves live ones; two runs at once delete each row once without error; a failing organisation does not stop the others.
- [x] **Step 19. Green.** `api/src/simulation/start-timer.ts` (every 10 minutes, `unref`, safe tick, like `freshness/start-timer.ts`), started from `api/src/main.ts`.
- [x] **Step 20. Refactor** the business logic with all tests green.

### API / endpoint

- [x] **Step 21. Red.** `api/test/simulation/routes.u17.test.ts`: all three routes need Contributor or higher (`403` for a Reader); another user and another organisation get `404` for a sandbox; `POST /sandboxes` refuses more than 20 changes, a long title or content, two changes to one item, and a body over 256 KB (`413`); a scenario prompt over 2,000 characters or empty gives `422`; the 31st sandbox call in a minute shares the preview limit and gets `429` with `Retry-After`, and the 11th scenario call in a minute gets `429` (NFR5.1, NFR5.2, NFR5.3, NFR5.6); the routes return the C1 `SandboxSession`, `ScenarioRun` and the proposals with the assessment; isolation tests for all three routes.
- [x] **Step 22. Green.** `api/src/simulation/routes.ts`, registered from `api/src/app.ts`; `scenarioRun` (60 s, max 10) added to `LIMITS` in `api/src/access/rate-limits.ts`; the OpenAPI spec gains the three routes' bodies and the `SandboxSession`, `ScenarioRun` and `Citation` schemas, and `POST /sandboxes` joins `/assessments` in the 30-second timeout list (C1, spec first).
- [x] **Step 23. Refactor** the API with all tests green.

### Environment, build and deploy

- [x] **Step 24. Isolation check and end-to-end.** Add `sandbox_sessions` and `scenario_runs` to `ISOLATED_TABLES` and the three routes to the route list in `scripts/check-isolation.ts`, with `isolation: table` tests for both tables, and run the OpenAPI breaking-change check; add `e2e/w-simulation.u17.test.ts`: a Contributor of organisation A makes a sandbox with no AI model configured and gets "assessment unavailable" with the directly linked items, runs a scenario and gets `unavailable`, turns the sandbox into a proposal and sees it in the proposals list; B's Contributor gets `404` on A's sandbox. No Compose, secret or workflow change (cicd-pipeline.md).

### Documentation and traceability

- [x] **Step 25.** Write `code-summary.md`, `traceability.json` and the source manifest; update `inception/contract-design/contract-summary.md` with the additive changes in `../functional-design/functional-spec.md` (C1 `POST /sandboxes` body and 30-second timeout, scenario and conversion responses, the three schemas; the proposal path split).

## Assumptions

- The `owners` and `newItemId` fields on a sandbox change (Step 7, in the `changes` JSON) are not asked for by a story; the design needs them because today's proposal path requires owners on a create and the walkthrough must be able to cite a created item (rules BR2.1, BR4.1). They live inside the JSON column, so no extra column is added.

## Story to step traceability

| Acceptance criterion | Steps |
|---|---|
| AC3.8.1 Affected items and a risk level are shown | 6, 7, 12, 13, 21, 22, 24 |
| AC3.8.2 Leaving creates no item or proposal | 9, 10, 12, 13, 18, 19 |
| AC3.8.3 The proposal carries the same assessment | 3, 4, 16, 17, 24 |
| AC3.9.1 The walkthrough cites the rules it used | 14, 15, 21, 22 |
| AC3.9.2 A sandbox change is used by the walkthrough | 14, 15 |
| AC3.9.3 The model is unavailable, and it says so | 14, 15, 24 |

## Sources
- `../functional-design/` (entities, rules, functional spec), `../nfr-requirements/`, `../nfr-design/security-design.md`, `../infrastructure-design/cicd-pipeline.md`.
- `inception/contract-design/contract-summary.md` (C1, C5, C7), `inception/units-generation/unit-of-work.md` (U17).
- The team's Testing Contract (TDD, 80% line coverage, CI).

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
  "input_sha256": "sha256:820b96624d81e21a900353f3bb9f15e6c2c73ba640d8a719f6f2477935024770",
  "contract_sha256": "sha256:a78c365615ef2e8e756bc013980845ff0bf844f1cc63455677df97adab0de188"
}
```
