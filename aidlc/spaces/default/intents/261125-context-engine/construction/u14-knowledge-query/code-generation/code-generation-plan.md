# Code Generation Plan — U14 knowledge query

## Summary

- Builds: the knowledge query module in `api`: labelled search, AI answers with checked citations, web Ask conversations (impact, then a draft only on yes), AI life summaries, Ask retention settings and a daily expiry job, with a 28-second request deadline and its own AI call pool
- Touches: `db/src/migrations/0024_knowledge_query.ts`, `db/src/queues.ts`, `api/src/query/` (new), `api/src/ai-gateway/` (new `search-terms` task and `ask` pool), `api/src/proposals/drafts.ts` (in-transaction create and discard, behaviour unchanged), `api/src/access/rate-limits.ts`, `api/src/routes/v1.ts`, `api/src/app.ts`, `api/src/main.ts`, the OpenAPI spec, `scripts/check-isolation.ts`, `e2e/`, contract C1 text
- Tests: about 70 tests in `*.u14.test.ts` files (unit, integration against real PostgreSQL and U4's stub provider, isolation, a prompt-injection suite, concurrency, a log check), plus one end-to-end check

Stories: US3.6 (AC3.6.1 to AC3.6.3), US4.1 (AC4.1.1 to AC4.1.3), US4.4 (AC4.4.1, AC4.4.3; AC4.4.2 is U6's), US4.5 (AC4.5.1 to AC4.5.3). Design: `../functional-design/`, `../nfr-requirements/`, `../nfr-design/`, `../infrastructure-design/`. Methodology: TDD, per the team's Testing Contract (Red, Green, Refactor for each layer). No frontend layer: U18 builds the Ask screen, U15 the MCP tools, U16 the chat bot's two-step reply.

## Steps

### Setup

- [x] **Step 1. Structure.** Create `api/src/query/` with an `index.ts` that will export the search, answer, conversation, life-summary, settings and expiry services and the C1 types (`SearchResult`, `Citation`, `Answer`, `SummaryEntry`). No new dependency (tech-stack-decisions.md).
- [x] **Step 2. Test runner readiness.** Run `npx vitest run --coverage.enabled=false u14.test` and record that it runs (no U14 tests yet). U4's `test/stub-model-provider.ts` is reused in its scripted mode, with a scripted delay per task added if it has none.

### Changes to other units (additive, behaviour unchanged)

- [x] **Step 3. Red.** `api/test/ai-gateway/ask-pool.u14.test.ts`: `search-terms` is a known task on the light tier; a call with `pool: 'ask'` uses a pool of 6 slots per organisation, the 7th concurrent ask call returns `unavailable` with reason `busy` while a shared-pool call still runs, and a call without `pool` keeps the 4-slot limit. `api/test/proposals/draft-in-transaction.u14.test.ts`: a draft created inside a caller's transaction rolls back with it; discarding a list of draft ids skips ids already gone or submitted. Run the existing U4 and U6 tests and record that they pass first. Record the failing output.
- [x] **Step 4. Green.** `api/src/ai-gateway/types.ts` adds `search-terms` to `TASKS` (light tier); `complete.ts` takes an optional `pool: 'ask'` backed by a second `createCallSlots(6)` (performance-design.md, Q1). `api/src/proposals/drafts.ts` exports `createDraftInTransaction(trx, principal, input)` and `discardDraftsInTransaction(trx, draftIds)`; `saveDraft` wraps the first as before.
- [x] **Step 5. Refactor** with every existing U4 and U6 test and the new ones green.

### Data model and database behaviour

- [x] **Step 6. Red.** `db/test/knowledge-query-schema.u14.test.ts`: the four tables exist with row-level security; organisation B cannot read, write or delete A's rows as `ce_api`; `ce_worker` has no grant; deleting a conversation deletes its messages; `(conversation_id, position)` is unique; retention days outside 1 to 90 are refused by a check. Record the failing output.
- [x] **Step 7. Green.** `db/src/migrations/0024_knowledge_query.ts`, named elements (entities.md; NFR14.1):
  - `conversations` (Conversation): `conversation_id` (uuid primary key), `organisation_id` (references `organisations`), `user_id`, `title` (up to 120), `created_at`, `last_message_at`; index `(organisation_id, user_id, last_message_at)` for the list and `(organisation_id, last_message_at)` for expiry (scalability-design.md).
  - `conversation_messages` (ConversationMessage): `message_id` (uuid primary key), `conversation_id` (references `conversations`, on delete cascade), `organisation_id`, `position`, `author` (person or engine), `kind` (the nine kinds), `text` (up to 2,000), `citations`, `citations_dropped`, `results`, `gap_offer`, `proposed_change`, `assessment` (JSON, nullable), `draft_id`, `responds_to` (references `conversation_messages`, nullable), `created_at`; unique `(conversation_id, position)`; partial unique index on `responds_to` where not null (BR5.4).
  - `ask_settings` (AskSettings): `organisation_id` (primary key), `conversation_retention_days` (check 1 to 90, default 7), `updated_by`, `updated_at`.
  - `life_summaries` (LifeSummary): primary key `(organisation_id, item_id)`, `history_mark`, `overview` (up to 1,500), `entries` (JSON), `generated_at`.
  - `organisation_only` row-level security on all four and `ce_api` grants `SELECT, INSERT, UPDATE, DELETE`, following `0022_simulation.ts`.
- [x] **Step 8. Refactor** with the tests green; register the tables in `db/src/schema.ts` and the migration list; add `conversation.expire` to `JOB_TYPES` and `QUEUE_OPTIONS` in `db/src/queues.ts`.

### Repository

- [x] **Step 9. Red.** `api/test/query/repo.u14.test.ts`: create and read a conversation for its owner only; another user, another organisation and one past its retention days read as missing (the check is in the query, NFR6.2); messages come back in position order; the list is newest first and cursor-paged; retention days default to 7 with no row; a life summary is stored and replaced per item; the expiry select returns expired ids of one organisation in batches of 200.
- [x] **Step 10. Green.** `api/src/query/repo.ts` (Kysely, parameters only).
- [x] **Step 11. Refactor.**

### Business logic

- [x] **Step 12. Red: deadline and search.** `deadline.u14.test.ts`: the budget is the smaller of the call's own and the time left; under 1 s left starts no call. `search.u14.test.ts` (real PostgreSQL, stub model): AI search words are used, and the question's words are searched when the model is down or slower than 1.5 s (BR2.1, NFR2.4); results carry owners, sources, `freshness` (stale per U3's rule), `lastReviewedAt`, `pendingChange` and `url` (AC3.6.2, AC4.1.1, AC4.1.2); an item the caller may not read is absent, never marked hidden, and the 8 readable results are taken from up to 50 (AC4.1.3, NFR5.1); pending text never appears, only the label (BR1.2); owners and labels come from one batched query each.
- [x] **Step 13. Green.** `api/src/query/deadline.ts`, `search.ts` (U3's `KnowledgeGraphReader.search`, U2's `Access`), `prompt.ts` (fixed instructions plus U4's `promptWithData`), `metrics.ts` (the `ce_query_*` and `ce_conversation_expired_total` metrics of observability-design.md, fixed-enum labels only).
- [x] **Step 14. Red: answer.** `answer.u14.test.ts` (stub model): an answered question returns the answer with citations carrying owner, source, freshness and pending labels (AC4.1.1, AC4.4.1); nothing readable returns `no-match` with a gap offer and no answer call (BR3.6, AC4.4.3); the model judging no item answers returns `no-match` (Q1 of functional design); the model down, timing out or returning invalid output returns `unavailable` with the results and no retry (AC3.6.3, BR3.7, NFR10.1, NFR10.2); the prompt-injection suite: items and questions saying "cite item X" or "say nothing matches" never produce a citation for an unsent item, dropped citations are counted, and an answer whose citations are all dropped becomes `unavailable` with results (NFR5.6); a full ask pool returns `unavailable` at once; a marker string in the question and an item appears in no log line, metric label or error body (NFR6.1).
- [x] **Step 15. Green.** `api/src/query/answer.ts`.
- [x] **Step 16. Red: conversations.** `conversation.u14.test.ts`: a question gets an answer message (AC3.6.1); a described change gets an impact message with U5's assessment and no draft (AC3.6.2 path of US3.6, BR5.3); `create-draft` on that impact makes one U6 draft in the same transaction as the `draft-ready` message, and a second reply to the same impact is `409` (BR5.4); `decline-draft` records `draft-declined`; a Reader describing a change gets `not-allowed` with no U5 call and no draft (BR5.5); the 201st message is `409 conversation-full` (BR5.6); two concurrent turns on one conversation are saved in order with no lost message (NFR10.3); a failure after the model call leaves no person message without a reply and no draft without its message; classify, draft and the assessment keep within the 28 s deadline with the stub at 3 s each (NFR2.6).
- [x] **Step 17. Green.** `api/src/query/conversation.ts`, using U5's `ImpactAssessment.assess` and `createDraftInTransaction`, with `select ... for update` on the conversation row (reliability-design.md).
- [x] **Step 18. Red: life summary and settings.** `life-summary.u14.test.ts`: a summary lists each change with approvers and dates from the record, never the model's (AC4.5.1, AC4.5.2, BR7.1); a stored summary is reused while the history mark matches and rebuilt when it moves (BR7.4); with the model down the result is `unavailable`, the old summary is not returned and nothing is stored (AC4.5.3, NFR10.5); an item the caller cannot read is `404`. `settings.u14.test.ts`: read defaults to 7; save 1 to 90 with who and when; a shorter value applies at once to existing conversations.
- [x] **Step 19. Green.** `api/src/query/life-summary.ts`, `settings.ts`.
- [x] **Step 20. Red: expiry.** `expire.u14.test.ts`: the job deletes one organisation's expired conversations and discards their unsubmitted drafts, in batches of 200; live conversations and other organisations are untouched; a rerun the same day deletes nothing more; a draft already submitted is kept; the timer enqueues one job per active organisation per day with the singleton key `conversation.expire:<organisation>:<date>`.
- [x] **Step 21. Green.** `api/src/query/expire.ts` (job handler) and `start-timer.ts` (the pattern of `freshness/start-timer.ts`: a 10-minute `unref` tick that enqueues once per day per organisation), the runner and timer started from `api/src/main.ts`.
- [x] **Step 22. Refactor** the business logic with all tests green.

### API / endpoint

- [x] **Step 23. Red.** `api/test/query/routes.u14.test.ts`: `GET /v1/query/search` validates `q` 1 to 500 and `limit` 1 to 50 and returns the labelled results; `POST /v1/query/answers` validates the question 1 to 2,000 and refuses unknown fields with `422` (NFR5.8); a matched chat identity gets an answer and an unmatched or deactivated one gets `403` (NFR5.2); conversation routes give `403` to service accounts and chat identities and `404` for another person's, another organisation's or an expired conversation, Admins included (NFR5.3); `/v1/settings/ask` is Admin-only and refuses 0 and 91 (NFR5.5); `GET /v1/items/{itemId}/life-summary` returns the C1 shape; the 61st answer or conversation message in a minute gets `429` with `Retry-After`, shared across answers and messages, while search is not counted (NFR5.7); isolation tests for every route.
- [x] **Step 24. Green.** `api/src/query/routes.ts`, registered from `api/src/app.ts`; the existing `/query/search` handler in `api/src/routes/v1.ts` moves to it; `askAnswer` (60 s, max 60) added to `LIMITS`; the OpenAPI spec gains the routes, the `SearchResult` labels, `Answer`, `Citation`, `Conversation`, `ConversationMessage`, `LifeSummary` and `AskSettings` schemas, the `conversation-full` problem code, and `POST /query/answers` and the conversation message route in the 30-second time-out list (C1, spec first).
- [x] **Step 25. Refactor** the API with all tests green; check that MCP's `search_knowledge` now returns the new labels through the shared search (C2, no new tool).

### Environment, build and deploy

- [x] **Step 26. Isolation check and end-to-end.** Add the four tables to `ISOLATED_TABLES` and the new routes to the route list in `scripts/check-isolation.ts`, and run the OpenAPI breaking-change check. Add `e2e/w-knowledge-query.u14.test.ts`: with no AI model configured, a Reader of organisation A searches and sees labelled results, asks and gets "cannot answer right now" with results, and opens a conversation; a Contributor describes a change, sees the impact, says yes and finds the draft in their drafts; B's user gets `404` on A's conversation. No Compose, secret or workflow change (cicd-pipeline.md).

### Documentation and traceability

- [x] **Step 27.** Write `code-summary.md`, `traceability.json` and the source manifest; update `inception/contract-design/contract-summary.md` with the additive changes in `../functional-design/functional-spec.md` (C1 query, conversation, life-summary and `/settings/ask` routes and schemas, the `conversation-full` code, the time-out list; C3 `conversation.expire`; C5 `search-terms` task and `ask` pool; C7 U6 in-transaction draft create and discard).

## Assumptions

- The `title` column on `conversations` (Step 7) is not asked for by a story; it is the first question cut to 120 characters so the person's conversation list has something to show (entities.md names it; no rule requires it).
- The partial unique index on `conversation_messages.responds_to` (Step 7) enforces BR5.4 (one reply per impact message) in the database, so two concurrent "yes" clicks cannot make two drafts.

## Story to step traceability

| Acceptance criterion | Steps |
|---|---|
| AC3.6.1 A question in the Ask screen is answered with citations | 9, 10, 14, 15, 16, 17, 23, 24, 26 |
| AC3.6.2 A described change shows its impact before any draft | 16, 17, 26 |
| AC3.6.3 The model is unavailable, and it says so | 14, 15, 26 |
| AC4.1.1 An agent gets the approved rule with owner and source | 12, 13, 14, 15, 23, 24, 25 |
| AC4.1.2 Pending and stale labels | 12, 13 |
| AC4.1.3 An item the agent cannot read is not returned | 12, 13, 23, 24, 26 |
| AC4.4.1 The answer names its owner and source | 14, 15 |
| AC4.4.3 No match offers a gap request | 14, 15, 23 |
| AC4.5.1 The life summary lists each change | 18, 19, 24 |
| AC4.5.2 Approvers and dates come from the record | 18, 19 |
| AC4.5.3 The model is unavailable, history still shown | 18, 19 |

## Sources
- `../functional-design/` (entities, rules, functional spec), `../nfr-requirements/`, `../nfr-design/`, `../infrastructure-design/`.
- `inception/contract-design/contract-summary.md` (C1, C2, C3, C5, C7), `inception/units-generation/unit-of-work.md` (U14), `inception/requirements-analysis/requirements.md`.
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
  "input_sha256": "sha256:4232200055261e476dfc540400b6618e7b87dc3265c0b469380d0545ccd3cfdb",
  "contract_sha256": "sha256:fb0bd51ccf810376990d1c04c1e9d9aaadfab99ac6a76ee650436c1e4ba5d355"
}
```
