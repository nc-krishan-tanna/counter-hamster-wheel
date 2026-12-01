# Code Generation Plan — U3 knowledge graph

## Summary

- Builds: the full knowledge graph behind U1's thin slice: built-in and organisation item and link types, append-only versions with field checks, typed links, archiving, current owners and unowning on deactivation, contexts with approval rules (highest level wins) and temporary contexts, "still correct" confirmations, history with before/after, PostgreSQL full-text search, depth-1/2 traversal, the paged map with a consistent as-of time, and the C7 reader/writer interfaces U6 and later units use.
- Touches: `db/` (migrations 0010 to 0013), a new `api/src/knowledge-graph/` module (replacing U1's `api/src/repo/items.ts`, `search.ts` and `domain/read.ts` behaviour behind the same routes), item, history and graph routes in `api/src/routes/v1.ts` and `api/openapi/v1.yaml`, U1's decide path (now calling `applyApprovedChange` and `approversFor`), the `user.deactivated` handler, `test/load/`, `.github/workflows/ci.yml`, `e2e/w9.u3.test.ts`.
- Tests: about 110 Vitest tests written first (TDD): database, repository, business logic, API, one isolation test per new route and the handler, a conditional load test at 10,000 items, and the W9 end-to-end check against the containers.

Upstream for every step: `../functional-design/` (`functional-spec.md` W1 to W7, `rules.md` BR1 to BR8, `entities.md`), `../nfr-requirements/` and `../nfr-design/` (security, performance, scalability, reliability, observability, logical components), `../infrastructure-design/` (specification, monitoring, CI/CD), `inception/contract-design/contract-summary.md` (C1, C3, C7 with U3's additive note), `inception/units-generation/unit-of-work.md` (U3), `inception/requirements-analysis/requirements.md` (FR1, FR2, FR9.3, FR10, FR1.5, FR1.6).

Stories built here: US2.12, US2.14, US3.3 (data), US3.5, US3.7, US5.1, US5.5 (unowning). Screens are U18's and U19's; proposals U6's. Until U6, the existing U1 proposal and decide path drives `applyApprovedChange`, and the W9 check exercises it end to end. U6 builds proposal support, weight and the context review loop; U3 provides `approversFor` with the governing context.

Methodology: TDD (team Testing Contract): Red with the failing output recorded in `code-summary.md`, Green, Refactor. TypeScript strict, the U1/U2 stack, no Rust (NFR Requirements Q2), no new dependency.

## Steps

### Step 1: Project structure (all stories)
- [x] New module `api/src/knowledge-graph/` exporting only through `index.ts`: `KnowledgeGraphWriter` (exported to U6's module path only; lint rule) and `KnowledgeGraphReader`.
- [x] `eslint.config.js`: `KnowledgeGraphWriter` importable only from `api/src/domain/decide.ts` (U1's decide path today) and, later, U6's module.

### Step 2: Test runner
- [x] U3's test files are named `*.u3.test.ts`; smoke test `db/test/runner.u3.test.ts`.
- [x] Record the command in `unit-test-instructions.md`: `npx vitest run --coverage.enabled=false u3.test`.

### Step 3: Data model / database — Red (BR1 to BR8; NFR9.1, NFR14.1)
Failing tests in `db/test/`: `schema.u3.test.ts` (every table, column, constraint and index in Step 4), `rls.u3.test.ts` (each new table hides organisation B), `grants.u3.test.ts` (insert-only tables refuse `UPDATE`/`DELETE` as `ce_api`, and the trigger refuses them for any role but `ce_migrate`; `links` allows only the removal columns to change; no `DELETE` on `items`), `migrate-u3.u3.test.ts` (U1 data migrates: existing items get their built-in type key; U1's `applies-to` links stay, as a retired built-in type). Record the failing output.

### Step 4: Data model / database — Green
- [x] `0010_item_types.ts`: `item_types` (`organisation_id`, `type_key`, `version`, `name`, `built_in`, `fields` jsonb, `status` `active, retired`, `proposal_id`, `approved_by`, `approved_at`; primary key `(organisation_id, type_key, version)`; entities ItemType, BR1.1 to BR1.3) seeded with the eight built-in types including `context`; `link_types` (same shape with `link_type_key`; entities LinkType, BR3.1) seeded with `governs, part-of, depends-on, owned-by, relates-to, supersedes, in-context`, plus `applies-to` as retired built-in. `items.type` becomes `type_key` referencing the type (U1 values kept); `items.status` allows `archived` (BR4.1); `items` gets `last_reviewed_by` (entities Item, BR7.2). `links.link_type` references `link_types` instead of U1's fixed check.
- [x] `0011_versions_and_links.ts`: `item_versions` gets `type_version`, `type_fields` jsonb, `applies_to` jsonb, `review_period_days` (1 to 3650), `status`, `approval_rule` (`item-owners-only, item-or-context-owners, context-owners-only`, context items only), `valid_until` date, `still_relevant_while` text (at most 2000), `proposed_by`, `reason` (entities ItemVersion, BR1.2, BR6.2, BR6.6, BR7.1, BR8.5); flags allow `admin-override`. `links` gets `added_at`, `removed_at` (BR8.4). Partial indexes `links (organisation_id, from_item_id) WHERE removed_in_version_id IS NULL` and the same on `to_item_id`; index `item_versions (organisation_id, item_id, approved_at)`; a partial unique index of one live `in-context` link per item (BR3.4). Existing U1 rows are filled from the organisation's default review period and the proposal's proposer and reason.
- [x] `0012_ownership_confirmations_search.ts`: `ownership_changes` (`ownership_change_id`, `organisation_id`, `item_id`, `removed_owner`, `reason` `owner-deactivated`, `became_unowned`, `occurred_at`; entities OwnershipChange, BR5.2), `review_confirmations` (`confirmation_id`, `organisation_id`, `item_id`, `version_id`, `confirmed_by`, `confirmed_at`; entities ReviewConfirmation, BR2.5), `item_search` (`organisation_id`, `item_id`, `document` tsvector; GIN index; NFR Design performance) built for existing items.
- [x] `0013_u3_policies_grants.ts`: U1's row-level security policy on every new table; grants and the insert-only trigger per Step 3.

### Step 5: Data model / database — Refactor
- [x] Tests stay green.

### Step 6: Repository / data access — Red
Failing tests in `api/test/repo/`: `types-repo.u3.test.ts`, `versions-repo.u3.test.ts` (next number, point-in-time), `links-repo.u3.test.ts` (depth 1 and 2 both ways, archived ends, live-at-time), `context-chain-repo.u3.test.ts` (recursive walk, archived passed through, 50-step stop), `owners-repo.u3.test.ts` (current owners = version owners minus later removals), `search-repo.u3.test.ts` (ranking, archived excluded, organisation isolated), `graph-page-repo.u3.test.ts` (2,000 per page, stable order, consistent as-of across pages). Record the failing output.

### Step 7: Repository / data access — Green
- [x] Kysely repositories in `api/src/knowledge-graph/repo/`, all through U1's `withOrganisation`; U1's `repo/items.ts` and `repo/search.ts` delegate to them.

### Step 8: Repository / data access — Refactor
- [x] Tests stay green.

### Step 9: Business logic — Red (BR1 to BR8)
Failing tests in `api/test/domain/`: `apply-change.u3.test.ts` (create and change checks, type fields against the type version, retired types usable for existing items, base-version refusal, links both ends, archive, search row rewritten), `history.u3.test.ts` (versions, ownership changes and confirmations; before/after labelled added, removed, changed), `ownership.u3.test.ts` (deactivated person dropped and never copied back, group emptied, unowned notified once, re-owning, lock with apply), `contexts.u3.test.ts` (approval rules, highest wins, default nearest-context rule, create-proposal form, governing context returned, archived contexts passed through, loop refused under two concurrent changes), `types.u3.test.ts` (Admin-only approval of type changes; built-ins locked), `confirmations.u3.test.ts`, `read.u3.test.ts` (owners or unowned, stale label, restricted sources), `temporary-contexts.u3.test.ts`. Record the failing output.

### Step 10: Business logic — Green
- [x] `KnowledgeGraphWriter`: `applyApprovedChange` (locks the item row; the organisation context advisory lock first when an `in-context` link changes), `currentVersions`, `owners`, `approversFor` (item id or create form), `recordConfirmation`. `KnowledgeGraphReader`: `getItems` (with `atTime`), `neighbours` (with `includeArchived`), `search`, `staleItems`, `typeDefinitions`, `temporaryContexts`.
- [x] U1's decide path calls `approversFor` (replacing its own owner check) and `applyApprovedChange` inside its decision transaction; U1's proposal validation calls U3's checks for type fields, links, owners and applies-to.
- [x] `user.deactivated` handler in `api/src/knowledge-graph/deactivation.ts` (BR5.2, BR5.3), registered with U1's job runner; unowned notices through `Notify` (U2's placeholder until U7).

### Step 11: Business logic — Refactor
- [x] Tests stay green.

### Step 12: API / endpoint — Red
Failing tests in `api/test/http/`: `items-routes.u3.test.ts` (`GET /v1/items`, `GET /v1/items/{id}`, `GET /v1/items/{id}/versions` with before/after, `GET /v1/items/{id}/links`), `graph-routes.u3.test.ts` (`GET /v1/graph?cursor&limit&asOf`), `types-routes.u3.test.ts` (`GET /v1/item-types`, `GET /v1/link-types`), `search-route.u3.test.ts`; `api/test/isolation/isolation.u3.test.ts` (each route and the handler as organisation B); `metrics.u3.test.ts` (histograms, counters, gauges; the three alerts in U2's `/alerts`). Record the failing output.

### Step 13: API / endpoint — Green
- [x] Paths in `api/openapi/v1.yaml` first (spec first, C1), then routes; MCP `get_item`, `get_item_links` and `search_knowledge` use the new reader (U15 extends them later).

### Step 14: API / endpoint — Refactor
- [x] Tests stay green.

### Step 15: Frontend behavior — not in U3
- [x] No step: screens are U18's and U19's. U1's basic item page keeps working on the new reader.

### Step 16: Environment and build configuration (Infrastructure Design Q1)
- [x] `test/load/u3.load.ts`: seeds one organisation (10,000 items, 50,000 versions, 30,000 links, contexts 10 deep) and checks every target in `../nfr-requirements/performance-requirements.md`, after a warm-up pass, taking the median of three runs, each run with a 60-second timeout.
- [x] `test/load/u3-paths.txt`: the paths that trigger it: `api/src/knowledge-graph/**`, `api/src/db/**`, `db/src/migrations/**`, `api/src/routes/v1.ts`, `api/src/access/**`, `compose.yaml`, `package-lock.json`, `test/load/**`, `.github/workflows/ci.yml` (shared database access and row-level security code included, per the infrastructure review).
- [x] `.github/workflows/ci.yml`: job `load-u3`, pull requests only; a first step compares changed files with `u3-paths.txt` and skips the rest when none match; otherwise starts an ephemeral Compose stack and runs the load test; a missed target fails the job and blocks the merge.
- [x] `e2e/w9.u3.test.ts` (W9, against the containers): create a context with an approval rule and an item inside it; the right approver decides; a second approval on an out-of-date base is refused; link two items and see both ends; archive one and see "archived" on the other; history shows who, when and why with before/after; deactivate the only owner and see "unowned"; search finds the item and not the archived one; the map pages back consistently.

### Step 17: Documentation and traceability
- [x] `code-summary.md`, `source-manifest.json`, `traceability.json` for this Unit.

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
