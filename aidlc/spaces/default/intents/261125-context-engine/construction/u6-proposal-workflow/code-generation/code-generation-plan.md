# Code Generation Plan — U6 proposal workflow

## Summary

- Builds: the approval workflow in `api` on top of what U1 and U3 already do (raise, decide, apply): required approvers per owner entry, request changes and resubmit, Admin override, withdraw, out-of-date with a confirmed rebase, assessment stored per revision by a job, drafts, gap requests, supporters with the re-assess loop, and the reroute when an owner leaves
- Touches: one migration (`db/src/migrations/0023_proposal_workflow.ts`), `db/src/grants.ts`, `db/src/queues.ts`, `db/src/schema.ts`; `api/src/proposals/` (new module); `api/src/domain/propose.ts`, `decide.ts`, `etag.ts` and `proposal-schema.ts` (extended); `api/src/repo/proposals.ts` and `decisions.ts`; U3's `api/src/knowledge-graph/writer.ts`, `deactivation.ts` and `repo/` (the additive changes in the functional spec); `api/src/app.ts`, `main.ts`, `access/rate-limits.ts`, `metrics.ts`, `api/openapi/v1.yaml`, `scripts/check-isolation.ts`, `e2e/`, and the C1/C7 text in `inception/contract-design/contract-summary.md`
- Tests: about 110 tests in `*.u6.test.ts` files (schema and grants, repository, party building, decide, resubmit and rebase, override, withdraw, supports, re-assess, drafts, gaps, reroute, job, routes, concurrency, migration on seeded data, isolation, a regression of every existing proposal and U3 test) plus one end-to-end check
- No frontend: U19 builds the Reviews screens and U15 the MCP tool

Stories: US2.1 to US2.9 and US2.11 to US2.14, US4.4 and US5.5 (46 acceptance criteria, listed at the end). Design: `../functional-design/`, `../nfr-requirements/`, `../nfr-design/`, `../infrastructure-design/`. Methodology: TDD per the team's Testing Contract (Red, Green, Refactor for each layer). The work is split into five slices so each can be reviewed and run on its own, in this order: A schema and U3 changes, B parties and deciding, C resubmit, withdraw, override, D assessment job and supports, E drafts, gaps, reroute, routes and wiring.

## Steps

### Setup

- [x] **Step 1. Structure.** Create `api/src/proposals/` with `index.ts` exporting the workflow service and its types. No new dependency (tech-stack-decisions.md).
- [x] **Step 2. Test runner readiness and baseline.** Run `npx vitest run --coverage.enabled=false u6.test` (no U6 tests yet) and, as the baseline, the existing proposal and U3 tests with `npx vitest run --coverage.enabled=false api/test/domain api/test/knowledge-graph api/test/repo`; record that both run and what passes.

### Slice A: schema, grants and U3's additive changes

- [x] **Step 3. Red: schema.** `db/test/proposal-workflow-schema.u6.test.ts`: the eight new tables exist with row-level security and an organisation column; organisation B cannot read or write A's rows as `ce_api`; `ce_worker` has no grant on any; `approvals`, `change_requests`, `supports`, `decisions` refuse UPDATE and DELETE (insert-only trigger pair) while `approval_parties` and `drafts` allow the writes the design lists; `proposals` accepts the new statuses, kinds, origins and proposer kind and refuses others; `ce_api` may update only the listed `proposals` columns; `item_versions.owners` accepts an empty list only for a version from an approved create; each index of `performance-design.md` exists. Record the failing output.
- [x] **Step 4. Green.** `db/src/migrations/0023_proposal_workflow.ts` (entities.md; BR1.5, BR2.x), registered in `db/src/migrate.ts` and `db/src/schema.ts`; grants in `db/src/grants.ts`; the `insert_only` triggers as in migrations 0009 and 0013; `proposal.reassess` added to `JOB_TYPES` and `QUEUE_OPTIONS` in `db/src/queues.ts`.
- [x] **Step 5. Refactor.** The migration also backfills parties for existing open proposals (reliability-design.md).
- [x] **Step 6. Red: migration on seeded data.** `db/test/proposal-workflow-migration.u6.test.ts`: a database seeded at migration 0022 with open, approved and rejected proposals is migrated; nothing existing changes, open proposals get parties, and the existing proposal tests pass before and after.
- [x] **Step 7. Green.** Fix what the test finds in the migration.
- [x] **Step 8. Red: U3 additive changes.** `api/test/knowledge-graph/parties.u6.test.ts`: `approvalPartiesFor` returns owner entries with active people, drops entries with nobody active, returns `contextItemId` for the no-rule fallback, and agrees with `approversFor` on people, rule and governing context for every rule; `applyApprovedChange` accepts a list of approvals (the final approver is `approved_by`, the rest are kept) and an optional confirmed-replaces version; a create may have no owners; every existing U3 test still passes.
- [x] **Step 9. Green.** `api/src/knowledge-graph/writer.ts` and `repo/` changes; `proposal-schema.ts` accepts an empty owner list on a create.
- [x] **Step 10. Refactor** with all U3 and proposal tests green.

### Slice B: parties and deciding

- [x] **Step 11. Red: repository.** `api/test/proposals/repo.u6.test.ts`: write and read parties, approvals, change requests, supports, links, drafts, gap requests and settings; replacement of parties on a new revision; the inbox query ("mine" for a person and for their groups) with keyset paging and the proposal page reads.
- [x] **Step 12. Green.** `api/src/proposals/repo.ts` and the extended `api/src/repo/proposals.ts` and `decisions.ts` (Kysely, parameters only).
- [x] **Step 13. Red: parties.** `parties.u6.test.ts`: the table in `security-design.md` for each rule; the satisfied rule (an ownerless item under a context with owners needs the context party or the pool, never zero approvals); a group counts once; a link proposal has both ends; one person satisfying several parties approves them in one decision.
- [x] **Step 14. Green.** `api/src/proposals/parties.ts`, called on raise, resubmit, rebase and reroute.
- [x] **Step 15. Red: raise.** `raise.u6.test.ts`: AC2.1.x, AC2.2.x, AC2.11.x: roles (Reader refused, service account may raise); field and shape problems named with text kept; origin mapping; revision 1; an empty-owner create (BR1.5); the proposal is open with parties and `assessment: null`; idempotency (same key, same result; different request under the key, `409`); a conversion from U17's sandbox with its own assessment stores it and enqueues nothing.
- [x] **Step 16. Green.** Extend `api/src/domain/propose.ts` (`proposeInTransaction` and `propose` keep their signatures) and call `parties.ts`; enqueue `proposal.reassess` in the same transaction with the idempotency key `<proposalId>:<revision>`.
- [x] **Step 17. Red: decide.** `decide.u6.test.ts`: AC2.4.x to AC2.6.x, AC2.8.x: approve by one of two required owners leaves the proposal open and lists who is left; the last approval applies the change, writes the decision, the final approver is `approved_by`, the others are in the history, and siblings go out of date; reject needs a reason; a non-party gets `403`; a service account never decides; self-approval is flagged; the new ETag `id:status:revision:approvals` and a stale ETag gives `412`; out-of-date approval needs `winningVersionId` equal to the current version.
- [x] **Step 18. Green.** Extend `api/src/domain/decide.ts` and `etag.ts`; locks per item in id order, then the proposal (NFR10.5); `authorise` inside the lock.
- [x] **Step 19. Refactor** slice B with every existing and new test green.

### Slice C: request changes, resubmit, override, withdraw

- [x] **Step 20. Red.** `resubmit.u6.test.ts`, `override.u6.test.ts`, `withdraw.u6.test.ts`: request changes keeps the proposal as changes-requested with the reason stored (AC2.5.x); only the proposer resubmits from changes-requested or rebases from out-of-date; revision rises, approvals clear, parties and assessment rerun (BR2.7, BR3.1); an Admin override stands in for every unsatisfied party, needs a reason, and records who was overridden (BR2.5, AC2.7.x); withdraw only by the proposer while undecided, an Admin may withdraw for a departed proposer, and a decided proposal cannot be withdrawn (AC2.13.x, BR2.10, BR2.11); a decision cannot be changed after it is made.
- [x] **Step 21. Green.** `api/src/proposals/resubmit.ts`, `override.ts`, `withdraw.ts`.
- [x] **Step 22. Red: concurrency.** `concurrency.u6.test.ts`: ten parallel actions on one proposal give one outcome and no server error; two `api` copies deciding together give one winner (NFR10.5, NFR4.1).
- [x] **Step 23. Green.** Fix what the suite finds, with the locks of Step 18.

### Slice D: assessment job and supporters

- [x] **Step 24. Red: assessment job.** `reassess-job.u6.test.ts` with U4's stub provider: the handler assesses a revision outside any transaction and stores it only if the proposal is still that revision and not final (AC2.9.x); an unavailable model defers 5 minutes, 30 minutes, 3 hours (`DeferError`) then stores "unavailable" with the directly linked items; the final attempt stores "unavailable" before the error is rethrown; the proposal can still be decided meanwhile (NFR10.2).
- [x] **Step 25. Green.** `api/src/proposals/assess-job.ts`; the runner is created in `main.ts` beside the others.
- [x] **Step 26. Red: supporters and re-assess.** `support.u6.test.ts`: one support per person (a second gives `409`); weight counts active people and rounds as BR8.2 says; at the threshold a re-assess proposal is raised once, as the system, to the context's owners with the supporters' comments quoted as data; two parallel supports at the threshold raise one (NFR10.6); support on a rejected proposal is allowed, on other final ones is not; the Admin setting (default and bounds); a service account cannot support.
- [x] **Step 27. Green.** `api/src/proposals/support.ts`, `settings.ts`.

### Slice E: drafts, gaps, reroute, routes and wiring

- [x] **Step 28. Red: drafts and gaps.** `drafts.u6.test.ts`, `gaps.u6.test.ts`: drafts are private to their creator, editable and deletable, and submission raises a proposal and deletes the draft (AC2.12.x, AC2.14.x); a gap request routes to the nearest context's owners or to Approvers and Admins, is idempotent, and is accepted into a prefilled draft or dismissed with a reason (AC4.4.x).
- [x] **Step 29. Green.** `api/src/proposals/drafts.ts`, `gaps.ts`.
- [x] **Step 30. Red: reroute.** `reroute.u6.test.ts`: when a person leaves, waiting proposals on items they owned, on their contexts' items and creates under those contexts get parties recomputed, keep approvals already given, and the run twice gives the same rows (AC5.5.x, NFR10.4); an unowned item goes to Approvers; U3's deactivation handler calls an injected reroute, takes item locks once in ascending order, and also calls it when a group is emptied; 200 waiting proposals reroute within the budget.
- [x] **Step 31. Green.** `api/src/proposals/reroute.ts`; change `api/src/knowledge-graph/deactivation.ts` to the injected hook; `main.ts` passes it in.
- [x] **Step 32. Red: routes.** `routes.u6.test.ts`: every route of the functional spec (raise, get, list/inbox, decide, `PUT` resubmit, withdraw, support, settings, drafts, submission, gap requests, acceptance, dismissal): roles and refusals (NFR5.1), `404` for another organisation, body and text limits (`422`, `413`), idempotency keys required where the contract says, the three new rate limits and `429` with `Retry-After`, `GET /proposals/{id}` returns parties, `requiredApprovers`, approvals, weight and assessment, the contract's origin values are returned unchanged.
- [x] **Step 33. Green.** `api/src/proposals/routes.ts`, registered from `api/src/app.ts`; `LIMITS` gains `proposalRaise`, `draftWrite`, `proposalAct`; the OpenAPI spec gains the routes and schemas first (C1); metrics of `observability-design.md` in `api/src/metrics.ts`.
- [x] **Step 34. Refactor** slices D and E with all tests green.

### Environment, build and deploy

- [x] **Step 35. Isolation check and end-to-end.** Add the eight tables to `ISOLATED_TABLES` and the new routes to the route list in `scripts/check-isolation.ts` with `isolation: table` tests; run the OpenAPI breaking-change check; add `e2e/w-proposal-workflow.u6.test.ts`: a Contributor raises a change to an item with two owners, the first owner approves and it stays open, the second approves and it applies; a change request, resubmission and approval; a Reader and another organisation's user are refused. No Compose, secret or workflow change (cicd-pipeline.md).

### Documentation and traceability

- [x] **Step 36.** Write `code-summary.md`, `traceability.json` and the source manifest; update `inception/contract-design/contract-summary.md` with the additive changes in `../functional-design/functional-spec.md` (C1 routes and behaviour, C7 changes, C3 job).

## Assumptions

- The build is large and touches U3's built files; each U3 change is additive and guarded by U3's existing tests, run in Step 2 and again after Steps 9 and 31.
- Three requirement points the earlier reviews left as disclosed gaps are not designed away and are listed here for the end report: alerts in `monitoring-design.md` have no delivery path in the repo (operation phase); `../infrastructure-design/traceability.json` does not map NFR5.6 or NFR13.x; the CI rollback rehearsal runs only the `w7.u1` e2e test and does not cover U6.

## Story to step traceability

| Acceptance criteria | Steps |
|---|---|
| AC2.1.1 to AC2.1.3, AC2.2.1 to AC2.2.3 (raise, shape, role) | 3, 4, 13 to 16, 32, 33 |
| AC2.3.1 to AC2.3.3 (inbox, origin) | 11, 12, 32, 33 |
| AC2.4.1 to AC2.4.4, AC2.5.1 to AC2.5.3 (approve, reject, who may decide) | 13, 14, 17, 18, 20, 21 |
| AC2.6.1 to AC2.6.3 (self-approval flag) | 17, 18 |
| AC2.7.1 to AC2.7.3 (Admin override) | 20, 21 |
| AC2.8.1 to AC2.8.3 (out of date, winning version) | 8, 9, 17, 18, 20, 21 |
| AC2.9.1 to AC2.9.3 (assessment stored and retried) | 24, 25 |
| AC2.11.1 to AC2.11.3 (agent and extraction proposals) | 15, 16, 32 |
| AC2.12.1 to AC2.12.3, AC2.14.1 to AC2.14.3 (archive, link proposals, drafts) | 11, 28, 29 |
| AC2.13.1 to AC2.13.3 (withdraw) | 20, 21 |
| AC4.4.1 to AC4.4.3 (gap requests) | 28, 29 |
| AC5.5.1 to AC5.5.3 (leaving owner) | 30, 31 |
| BR2.7, BR2.11, BR8.1 to BR8.5, BR9.1 (rules with no story) | 20, 21, 26, 27 |

## Sources
- `../functional-design/` (entities, rules, functional spec), `../nfr-requirements/`, `../nfr-design/`, `../infrastructure-design/cicd-pipeline.md`.
- `inception/contract-design/contract-summary.md` (C1, C3, C7), `inception/units-generation/unit-of-work.md` (U6).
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
