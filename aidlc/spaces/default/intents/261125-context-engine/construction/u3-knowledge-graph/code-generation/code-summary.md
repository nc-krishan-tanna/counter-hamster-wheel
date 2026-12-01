# Code Summary — U3 knowledge graph

Built from the approved `code-generation-plan.md` (17 steps), tests first (team Testing Contract: TDD, Standard strategy, `mvp` scope). Application code is at the repository root; the full list of paths is in `source-manifest.json`. Unit command: `npx vitest run --coverage.enabled=false u3.test`.

## Files created or modified

| Area | Paths |
|---|---|
| Database (`db/`) | New: migrations `0010_item_types`, `0011_versions_and_links`, `0012_ownership_confirmations_search`, `0013_u3_policies_grants`, `0014_owner_groups_contributor`. Changed: `src/migrate.ts` (the four migrations), `src/schema.ts` (U3 tables and columns, `context` and the U3 link types, `ProposalChanges` U3 fields, `Source.excerpt` / `adminOnly`), `src/seed.ts` (the seeded Owners group is a Contributor group so it may own items; an organisation removed half-seeded also loses its built-in types) |
| Knowledge graph (`api/src/knowledge-graph/`, new) | `index.ts` (the only import path), `writer.ts` (`KnowledgeGraphWriter`: `applyApprovedChange` incl. Admin-approved type changes, `currentVersions`, `owners`, `approversFor`, `recordConfirmation`), `reader.ts` (`KnowledgeGraphReader`: `getItems` with `atTime`/`atVersion`, `neighbours`, `search`, `staleItems`, `typeDefinitions`, `temporaryContexts`, plus `readItem`, `links`, `history`, `graphPage`), `validate.ts`, `history.ts`, `deactivation.ts` (`user.deactivated`), `gauges.ts`, `metrics.ts`, `repo/` (`types`, `versions`, `links`, `contexts`, `owners`, `search`, `graph`) |
| API (`api/`) | Changed: `openapi/v1.yaml` (`/items/{itemId}/links`, `/graph`, `/item-types`, `/link-types`; U3 proposal fields; `ItemType` a key pattern), `src/domain/decide.ts` (approvers from `approversFor`; the change applied by `applyApprovedChange` in the decision transaction), `src/domain/propose.ts` (U3's checks), `src/domain/proposal-schema.ts` (U3 fields, organisation types), `src/domain/read.ts` and `src/domain/knowledge.ts` (links, graph, types, history entries), `src/repo/items.ts` and `src/repo/search.ts` (delegate to the knowledge graph; U1 write helpers removed), `src/routes/v1.ts` (four routes; out-of-date counter), `src/routes/operator.ts` (versions shape), `src/views.ts` (current owners, unowned, freshness, restricted sources, link state), `src/mcp/server.ts` (`get_item_links`; U3 proposal fields; organisation types), `src/metrics.ts` (`ce_kg_*`), `src/alerts.ts` (three U3 alerts), `src/app.ts` (binds U3 metrics), `src/main.ts` (runs the `user.deactivated` handler), `src/identity/index.ts` (exports `approverIds`). New: `src/jobs/runner.ts` (U1's runner moved from the worker, unchanged) |
| Worker | `worker/src/runner.ts` re-exports the runner from `api`; `worker/test/mail-config.u3.test.ts` covers U2's `mailConfig`, which had no direct test, because moving the runner took its covered lines out of the worker's share (74.8% against the 80% floor before this test, 81.1% after) |
| Tests | `db/test/` (`runner`, `schema`, `rls`, `grants`, `migrate-u3` `.u3.test.ts`; helper `u3-data.ts`); `api/test/repo/` (7 files); `api/test/domain/` (8 files); `api/test/http/` (`items-routes`, `graph-routes`, `types-routes`, `search-route`, `metrics`; harness `u3-harness.ts`); `api/test/isolation/isolation.u3.test.ts`; `api/test/lint/knowledge-graph-boundary.u3.test.ts`; `api/test/kg-fixture.ts`; `test/fixtures.ts` (search row for fixture items); `test/load/u3.load.ts`, `test/load/u3-paths.txt`; `e2e/w9.u3.test.ts`. U1/U2 tests adjusted to U3's planned changes: `db/test/schema.u1.test.ts` (new columns), `db/test/schema.u2.test.ts` and `api/test/repo/groups-repo.u2.test.ts` and `api/test/domain/permissions.u2.test.ts` (Owners group role), `api/test/repo/search-repo.u1.test.ts` (search row after a hand-written version), `api/test/domain/read.u1.test.ts` (versions shape), `api/test/mcp/mcp.u1.test.ts` and `scripts/test/check-isolation.u1.test.ts` (fourth MCP tool) |
| Build and CI | `vitest.config.ts` (a `load` project only when a `.load.ts` file is named), `eslint.config.js` (knowledge graph through `index.ts`; `KnowledgeGraphWriter` only in `api/src/domain/decide.ts`), `.github/workflows/ci.yml` (job `load-u3`) |

## Key implementation decisions

- **Rollback-safe schema.** U3's migrations only add tables, columns, indexes, triggers and grants, so the previous image still runs (infrastructure design, Rollback). `items.type` keeps its name and holds the type key; a trigger (`known_type`) makes it, and `links.link_type`, name a type the organisation has. New `item_versions` columns are filled from the proposal and settings when an older image leaves them out (`fill_item_version`), and a link's `removed_at` is stamped when only its removing version is given.
- **Types per organisation.** Every organisation gets the eight built-in item types and the link types (with `applies-to` retired) from a trigger on `organisations`, owned by `ce_migrate`; existing organisations are filled by the migration.
- **History is insert-only** for every role but `ce_migrate` (U2's trigger on `item_versions`, `item_types`, `link_types`, `ownership_changes`, `review_confirmations`); a link may only be removed, never deleted or re-pointed (`guard_link_change`).
- **Writes only through the decide path.** U1's decide asks `approversFor` and calls `applyApprovedChange` inside its transaction; the lint rule keeps `KnowledgeGraphWriter` out of routes, tools and other modules. Archiving is a change proposal with `status: 'archived'`; organisation type changes are `applyApprovedChange` with a `typeChange` (Admin only).
- **Current owners** are the version's owners minus later ownership changes; the deactivation job and an approval lock the item row, so they run one after the other; deactivated owners are dropped when a change is applied.
- **Approvers**: the highest unarchived context with a rule governs; otherwise item owners or the nearest unarchived context's owners; groups expanded, agents left out; nobody left means U2's approvers.
- **Search** is one `item_search` row per unarchived item (weights A title, B why, C content and text type fields), rewritten in the applying transaction; `websearch_to_tsquery` with `ts_rank_cd`.
- **Map** pages are keyed on first approval time and id; the cursor carries the first page's moment, so any api copy serves any page. Pages are read with a fixed number of set-based queries (see load test below).
- **Upgraded installs keep their owner groups (fix after review of W7 on the upgraded local stack).** U2's migration made every existing group a Reader group, and BR5.1 (U2's `canOwn`) refuses Reader groups as owners. So on a database built by U1 and upgraded through U2, items owned by a group could no longer be proposed or changed (W7 steps 2 to 6 answered 422). Migration `0014_owner_groups_contributor` raises any group named in an item's current owners from Reader to Contributor: these groups held ownership before roles existed. It is additive and idempotent; groups that own nothing keep their role. The seed's upgrade path also makes the seeded Owners group Contributor when it is Reader. Consequence: members of such a group get at least Contributor as their effective role (group roles count toward it, U2 BR2.2). Red, `npx vitest run --coverage.enabled=false migrate-u3.u3`: `Tests 3 failed | 4 passed (7)`: `expected 'Reader' to be 'Contributor'` (twice), `Error: Validation failed` from `propose`. Green: all 7 passing.
- **Job runner in `api`.** The `user.deactivated` handler needs the knowledge tables, which `ce_worker` cannot read, so U1's runner moved to `api/src/jobs/runner.ts` (the worker re-exports it) and `api` runs this one handler.

## Red runs (failing output before each Green)

| Layer | Command | Failing output (short) |
|---|---|---|
| Data model / database | `npx vitest run --coverage.enabled=false --project db u3.test` | `Test Files 4 failed | 1 passed (5)`, `Tests 15 failed | 3 passed`: `relation "item_types" does not exist`, `relation "ownership_changes" does not exist`, `column "proposed_by" does not exist`, `column "added_at" does not exist`, `links_link_type_check` violated |
| Repository | `npx vitest run --coverage.enabled=false -- -repo.u3.test` | 6 files failed: `Cannot find module '../../src/knowledge-graph/repo/versions.ts'` (and `links`, `contexts`, `owners`, `search`, `graph`). `types-repo` passed: its file was written while the first Red run failed to start (container health check timeout) |
| Business logic | `npx vitest run --coverage.enabled=false --project api apply-change.u3 contexts.u3 ownership.u3 history.u3 types.u3 confirmations.u3 read.u3 temporary-contexts.u3` | `Test Files 8 failed (8)`: `Cannot find module '../../src/knowledge-graph/index.ts'` |
| API / endpoint | `npx vitest run --coverage.enabled=false items-routes.u3 graph-routes.u3 types-routes.u3 search-route.u3 isolation.u3 metrics.u3` | `Test Files 5 failed | 1 passed (6)`, `Tests 15 failed | 16 passed`: `/v1/item-types`, `/v1/link-types`, `/v1/graph`, `/v1/items/{id}/links` answered 404; `tool get_item_links` unknown; no `ce_kg_*` histograms; no U3 alert lines (the 16 passing were existing U1 routes already on the new reader, the 404s and the gauges) |
| Frontend | none | No U3 step (screens are U18's and U19's) |

## Load test (`npx vitest run --coverage.enabled=false test/load/u3.load.ts`)

Seeded at 10,000 items, 50,000 versions, 30,010 links, contexts 10 deep; warm-up, then the median of three runs' p95, each run within 60 s. On the first run the map missed its targets (first page 2.31 s against 2 s, whole map 10.1 s against 5 s): the page query ran a per-item context subquery and per-link status subqueries that could not use the partial link indexes. The page read was rewritten to a fixed number of set-based queries; no target was changed. Final run, this machine:

| Target | Required | Measured |
|---|---|---|
| Search p95 (NFR2.1) | 1 s | 0.044 s |
| `GET /v1/items/{id}` p95 (NFR2.2) | 300 ms | 19 ms |
| Neighbours depth 2 p95 (NFR2.3) | 100 ms | 4 ms |
| Who may approve p95 (NFR2.3) | 50 ms | 4 ms |
| Apply a change p95 (NFR2.4, proposal insert included) | 500 ms | 9 ms |
| Map first page p95 (NFR3.1) | 2 s | 0.107 s |
| Whole map | 5 s | 0.618 s |

## Results

- U3: 28 test files, 184 tests passing (`u3.test`, including the worker's `mail-config.u3.test.ts` and the three owner-group upgrade tests).
- Full suite with coverage (`npx vitest run`): 101 files, 670 tests passing; 90.6% lines overall, every floor met (api, worker, web at least 80%).
- U2: 39 files, 270 tests passing (`u2.test`). U1: 34 files, 219 tests passing (`u1.test`).
- `npm run typecheck`, `npx eslint .`, `npx prettier --check .`, `npm run check:isolation` clean.
- Traceability sensor: passed.
- End-to-end, 2026-12-01, against the local containers on a database built by U1 and upgraded through U2 and U3 (including `0014`), with Mailpit: `e2e/w7.u1.test.ts`, `e2e/w8.u2.test.ts` and `e2e/w9.u3.test.ts` pass, 3 files, 17 tests. Before `0014`, W7 steps 2 to 6 failed on the upgraded database (owner groups left as Reader); that failure led to the fix above.
