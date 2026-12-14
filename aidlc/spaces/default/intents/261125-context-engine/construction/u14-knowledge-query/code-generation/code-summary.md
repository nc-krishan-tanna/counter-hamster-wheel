# Code Summary — U14 knowledge query

All 27 steps of `code-generation-plan.md` are done, tests first (TDD), on branch `aidlc/u14-knowledge-query`.

## Files

**Created**
- `api/src/query/`: `types.ts`, `index.ts`, `repo.ts`, `deadline.ts`, `prompt.ts`, `metrics.ts`, `search.ts`, `answer.ts`, `conversation.ts`, `life-summary.ts`, `settings.ts`, `expire.ts`, `start-timer.ts`, `routes.ts`, `service.ts`
- `db/src/migrations/0024_knowledge_query.ts` (`conversations`, `conversation_messages`, `ask_settings`, `life_summaries`, with row-level security and `ce_api` grants)
- Tests: `api/test/query/` (`setup.ts`, `api-helpers.ts`, deadline, search, answer, conversation, life-summary, settings, repo, expire, routes), `api/test/ai-gateway/ask-pool.u14.test.ts`, `api/test/proposals/draft-in-transaction.u14.test.ts`, `api/test/isolation/isolation.u14.test.ts`, `db/test/knowledge-query-schema.u14.test.ts`, `e2e/w-knowledge-query.u14.test.ts`

**Modified**
- U4 gateway: `types.ts` (`search-terms` task), `limits.ts`, `complete.ts` (`pool: 'ask'`, 6 slots, reason `busy`)
- U6: `proposals/drafts.ts`, `index.ts` (`createDraftInTransaction`, `discardDraftsInTransaction`)
- U3: `knowledge-graph/index.ts`, `reader.ts` (`visibleSources` exported)
- `access/rate-limits.ts` (`askAnswer` 60 a minute), `domain/errors.ts` (`conversation-full`), `routes/v1.ts` (`/query/search` moved to U14), `app.ts`, `main.ts` (routes, expiry runner and timer), `mcp/server.ts` (`search_knowledge` uses the shared search), `api/openapi/v1.yaml`
- `db/src/migrate.ts`, `queues.ts` (`conversation.expire`), `schema.ts`
- `scripts/check-isolation.ts`, `scripts/test/check-isolation.u2.test.ts`, `test/stub-model-provider.ts`
- `inception/contract-design/contract-summary.md` (C1, C2, C3, C5, C7 additive changes)

## Test results

| Run | Result |
|---|---|
| `npx vitest run --coverage.enabled=false u14.test` | 13 files, 100 tests passed |
| `npx vitest run --coverage.enabled=false api/test/ai-gateway api/test/proposals` | 21 files, 203 tests passed (196 before, plus the two new U14 files) |
| Full suite `npx vitest run` | 276 files, 2,160 tests passed; line coverage 95.24% overall, 96.16% in `api/src/query` (branches 77.74%) |
| `npm run typecheck`, `npm run lint`, Prettier check | clean |
| `npm run check:isolation` | every route, MCP tool, job type and listed table has an isolation test |
| OpenAPI breaking-change check (oasdiff against `origin/main`) | 0 errors; 90 warnings, all the new `conversation-full` value in the shared problem code enum |

Red runs were recorded for every Red step (failing output kept in the build report).

## Tests written but not run here

- `e2e/w-knowledge-query.u14.test.ts`: needs the running stack (`E2E_BASE_HOSTS`); it runs with the Construction Verification Command in Build and Test. It type-checks and lints.

## Key decisions and deviations

1. **End-to-end without a model:** without an AI model a described change is answered `unavailable` with search results (functional spec WF3 step 3, BR5.3), so the end-to-end test checks that reply rather than the impact-then-draft path the plan named; the draft path is tested in `conversation.u14.test.ts` and the routes with the stub provider.
2. **A classification failure** returns `unavailable` with results (WF3 step 3), not "treat as a question" as `performance-design.md` said; a test covers it.
3. **Read access** is role-level (U2 has no per-item restriction), so "an item above the Reader's role" is tested as an unknown role getting no results.
4. **`/query/search`:** `q` limit widened from 200 to 500; a blank `q` is now `422` where it used to return an empty list. MCP's `query` limit stays 200.
5. **Owners keep U1's `{kind, ref_id, name}` shape** in C1, so the change is additive; citations carry `usedVersion: 'approved'` to match U17's shared `Citation` schema.
6. **Draft proposals** describe one item's change (a U6 draft names one item), not 1 to 20 changes.
7. **U5 assessment** is built per call with the time left as its deadline.
8. **Life summaries** skip link changes made by another item's version (no entry kind for them); the history mark is the current version id, the latest confirmation time and the status.
9. **Expiry job key:** `conversation.expire:<organisation>:<date>`.
10. **Answer text** is capped at 2,000 characters; the deadline budget is whole milliseconds.
11. **`db/src/schema.ts` was edited with a shell command** during the build instead of a file tool; the diff is the planned table types only (65 added lines).
12. **No data-model element** was added beyond the design and the plan.
