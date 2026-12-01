## Review

**Verdict:** READY
**Reviewer:** aidlc-architecture-reviewer-agent
**Date:** 2026-12-01T08:13:48Z
**Iteration:** 1
**Verdict Dictated:** no

### Findings

| ID | Severity | Location | Finding | Required action | Status |
|---|---|---|---|---|---|
| R-01 | Major | api/src/repo/search.ts (searchItems), api/src/knowledge-graph/repo/search.ts (SELECT v.sources), api/src/domain/read.ts searchKnowledge, api/src/mcp/server.ts search_knowledge (`sources: r.sources`) | Search returns each hit's raw `sources`, including `excerpt` and `adminOnly`, to every reader. Only `readItem` applies `visibleSources`. A source marked `adminOnly` under `keep-raw-admin-only` therefore shows its excerpt to non-Admins through `GET /v1/query/search` and the MCP `search_knowledge` tool, which contradicts BR8.1 and the excerpt rule. No test in `api/test` exercises `adminOnly` through search. Today no write path in U3 produces an excerpt (manual sources keep only title and url), so the leak is latent, but the first unit that stores excerpts will expose them. | Pass search hits' sources through `visibleSources` with the reader's role and the organisation policy, or drop `excerpt` from search results. Add a test that an `adminOnly` source reads as `restricted` for a non-Admin in search and in the MCP search result. | New |
| R-02 | Major | db/src/migrations/0014_owner_groups_contributor.ts; code-summary.md "Upgraded installs keep their owner groups" | Added after the plan was approved: it is not in code-generation-plan.md. It raises every Reader group that owns any item to Contributor, so all members of such a group silently gain Contributor rights (they can propose) on upgrade. The role change is not recorded as an audit or role-change event, and the migration cannot be rolled back, since the previous role is not kept. The end-to-end failure it fixes is real (W7 steps 2 to 6 answered 422), but the authorisation change was made without a decision from the person. | Get an explicit decision on this authorisation change at the gate. If kept, record each raised group (organisation, group, previous role) in an audit or history table so it can be reversed, and state the effect in the upgrade notes. If not kept, change the owner check for pre-U2 groups instead of their roles. | New |
| R-03 | Minor | api/src/knowledge-graph/repo/owners.ts currentOwners and itemsOwnedBy; api/src/knowledge-graph/writer.ts (`const now = new Date()`) | An ownership removal counts only when `ownership_changes.occurred_at` (database `clock_timestamp()`) is later than the version's `approved_at`, which comes from the API process clock. When the API clock runs ahead of the database, a deactivation processed straight after an approval is treated as older than that version, and the removed owner stays a current owner. Applying a change drops deactivated people, so exposure is only the short window around a deactivation. | Take `approved_at` from the database (`clock_timestamp()`) in the same transaction, or order ownership changes by something not tied to two clocks. | New |
| R-04 | Minor | api/src/knowledge-graph/repo/contexts.ts ContextChainTooLong; api/src/knowledge-graph/writer.ts approversFor; api/src/domain/decide.ts mayApprove | `ContextChainTooLong` (BR6.3, a walk over 50 steps) is thrown but nothing catches or maps it, so an over-deep chain would surface as a 500 on approve and propose rather than a named validation error. | Map it to a validation error in `decide` and `propose`, and add a test with a chain longer than 50. | New |
| R-05 | Minor | api/src/knowledge-graph/repo/graph.ts graphPage | The map takes its as-of moment from the first page, but versions are stamped with the API process clock and may commit after that moment. A change stamped at or before the moment that commits later can be missing from later pages, so the pages are not a perfect snapshot. | Accept and document, or hold back versions committed after the first page read. | New |
| R-06 | Minor | db/src/migrations/0013_u3_policies_grants.ts (`GRANT UPDATE (status, ...) ON items`) | The database lets `ce_api` set `items.status` from archived back to active. Only the application refuses changes to archived items (BR4.1). | Add a trigger that refuses archived to active, or note the application-only enforcement. | New |

### Validation Tool Results

| Tool | Result | Interpretation |
|---|---|---|
| `npx vitest run --coverage.enabled=false u3.test` | PASS: Test Files 28 passed (28), Tests 184 passed (184) | Matches code-summary. None of these tests covers the search sources leak. |
| `aidlc engine sensor-traceability --stage code-generation --output-path .../code-generation/traceability.json` | `{"pass":true,"gaps":[],"orphans":[],"missing_from_table":[],...,"findings_count":0}` | Traceability holds. |
| `npm run typecheck` | Clean, no errors | |
| `npx eslint .` | Clean, no output | |
| Construction Verification Command (W7, W8, W9 in containers) | Not run by me, as instructed; reported passing 2026-12-01 | Not independently verified. |

### Summary

The write path is sound where I tried to break it: item lock before context lock, insert-only history triggers, link guard, row-level security on the new tables, and cycle and approver logic against BR6.3 to BR6.5. Two Major findings remain: raw source excerpts leave through search, and the unplanned migration 0014 changes group roles for existing installs. Both are fixable without redesign and neither pushes the count past the limit of two. READY, with both to be weighed at the gate.
