# Code Summary — U6 proposal workflow

## Files created / modified

Created: `db/src/migrations/0023_proposal_workflow.ts` (eight tables, wider `proposals` and `decisions` checks, new columns, indexes, grants, insert-only triggers, relaxed owners check for an approved create); `api/src/proposals/` (`constants`, `repo`, `parties`, `resubmit`, `withdraw`, `assess-job`, `support`, `settings`, `reroute`, `drafts`, `gaps`, `inbox`, `routes`, `index`); tests `db/test/proposal-workflow-schema.u6.test.ts`, `db/test/proposal-workflow-migration.u6.test.ts`, `api/test/proposals/*.u6.test.ts` (repo, parties, raise, decide, resubmit, override, concurrency, reassess-job, support, reroute, drafts, gaps, routes), `api/test/knowledge-graph/parties.u6.test.ts`, `api/test/isolation/isolation.u6.test.ts`, `e2e/w-proposal-workflow.u6.test.ts`.

Modified: `api/src/domain/{propose,decide,etag,knowledge,proposal-schema}.ts`, `api/src/repo/{proposals,decisions}.ts`, U3's `api/src/knowledge-graph/{writer,deactivation,index}.ts`, `api/src/simulation/convert.ts`, `api/src/{app,main,metrics,views}.ts`, `api/src/routes/v1.ts`, `api/src/access/rate-limits.ts`, `api/openapi/v1.yaml`, `db/src/{migrate,queues,schema}.ts`, `scripts/check-isolation.ts`, `db/test/schema.u1.test.ts` and `api/test/http/routes.u1.test.ts` (existing assertions widened for the new columns and the new `PUT /v1/proposals/{proposalId}`), and `inception/contract-design/contract-summary.md` (one additive C1, C3, C7 paragraph). Prettier also reformatted lines in several touched existing files (for example `db/src/schema.ts`, `api/src/main.ts`), so their diffs include formatting-only changes.

## Key decisions

- Parties come from a new U3 operation `approvalPartiesFor`, kept in step with `approversFor`; an ownerless item can never be satisfied with no approval.
- Override lives in `domain/decide.ts`; there is no separate `override.ts`.
- The ETag stays `"id:status"` when the proposal is at revision 1 with no approvals (existing tests rely on it) and is `"id:status:revision:approvals"` otherwise.
- Table grants are inside the migration, not `db/src/grants.ts` (putting them there broke the upgrade tests).
- A create may omit owners; an explicit empty list is still refused.
- Resubmission keeps the original reason. A non-final decision returns the outcome `pending` or `changes-requested`.
- The assessment runs as the `proposal.reassess` job on its own runner in `api`, with deferred retries.

## Test coverage

- U6 command (`npx vitest run --coverage.enabled=false u6.test`): 17 files, 151 tests, pass (re-run by the conductor after the review fixes).
- Wider run (api and db projects, developer's run): 181 files, 1,440 tests, pass. ESLint and typecheck clean (re-run by the conductor); `npm run check:isolation` passes.
- Line coverage of `api/src/proposals`: 98.12% (statements 93.29%, branches 82.25%, functions 96.81%). The project floor of 80% is checked by Build and Test on the full suite.

## Written but not executed here

- `e2e/w-proposal-workflow.u6.test.ts`: needs the running container stack; only linted and typechecked.
- The OpenAPI breaking-change check: runs only in CI; the change is additive.

## Deviations and gaps

1. Reroute recomputes every waiting proposal in the organisation, not only those reached through the context chain (a `shortcut:` comment marks it). It is correct but heavier than designed (NFR1.6 is unmeasured).
2. The concurrency test runs against one connection pool; the "two `api` copies" case was not built.
3. Metrics: the five counters exist; the `ce_proposal_open` and `ce_assessment_pending` gauges were not added.
4. No load tests were written, so the latency budgets (NFR1.x) and the 2,000-open-proposals size (NFR4.2) are not measured; the traceability marks them `N/A` for that reason, not because they do not apply.
5. NFR6.1 has no marker-string log test; the code logs ids and counts only.
6. The reassess-job test uses fake assess functions instead of U4's stub provider, so the stub path is not exercised.
7. Not every layer was captured red first: resubmit, withdraw, override, concurrency, support, drafts, gaps and routes tests passed on their first run, and for routes the code was written before the test. Separate refactor passes were not done, only lint and format cleanups.
8. A party that already approved and then left, with all parties now satisfied, needs an Admin override to finish.
9. The migration does not backfill parties; they are computed with the full rule the first time a proposal is read or acted on (the reviewer found an owner-only backfill could under-require approvals, so it was removed).
10. The developer used shell edits against the project rule: two `sed -i` edits (a type change in `propose.ts` and `repo/proposals.ts`), a temporary debug test written with `cat` (deleted), and `prettier --write` over touched files. The results are tested.
11. Carried from the design stages: the three alerts in `monitoring-design.md` have no delivery path in the repo; the infrastructure design's traceability does not map NFR5.6 or NFR13.x; the existing CI rollback rehearsal does not cover U6.
12. An ingestion test timed out once on a storage container and passed on re-run.
13. Review: the first code review pass produced no file after four reviewer timeouts, so it is recorded as incomplete; the second pass gave READY with 2 Majors and 5 Minors. Both Majors were fixed after that pass, test first, and the fixed code was not re-reviewed: (a) a `changes-requested` proposal can no longer be approved, rejected or overridden by others (only the proposer resubmits or withdraws); (b) the owner-only migration backfill was removed. Also fixed: an Admin who approved as a party can still override later (the approvals unique index now includes `is_override`; migration 0023 was edited in place, safe only because it has not been applied anywhere yet).
14. Still open from that review (Minor): `decide.ts` takes its item lock set from parties read before the proposal lock, so a reroute in between could leave an item unlocked; the review's concern about a stale assessment after a rebase was checked and does not apply (a revision is always raised).
