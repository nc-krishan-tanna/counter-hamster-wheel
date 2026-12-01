# Security Requirements — U3 knowledge graph

U3 holds the organisation's knowledge and its history, so its security weight is isolation, unchangeable history, and role-checked reading. U1's and U2's security requirements still apply (`../../u1-walking-skeleton/nfr-requirements/security-requirements.md`, `../../u2-identity-admin/nfr-requirements/security-requirements.md`). Rules are `BRx.y` in `../functional-design/rules.md`; workflows `W<n>` in `../functional-design/functional-spec.md`; requirements in `inception/requirements-analysis/requirements.md`; contracts in `inception/contract-design/contract-summary.md`. Answers are `Q<n>` in `nfr-requirements-questions.md`. IDs below are U3's own.

| ID | Requirement | Pass/fail check |
|---|---|---|
| NFR5.1 | Every U3 read and write goes through U2's request pipeline and `Access.check`; Readers can read and search but never write (BR8.1, BR8.2) | Tests: a Reader's write on every U3 route answers `403`; a Reader's read and search succeed |
| NFR5.2 | Only U6 can write approved knowledge: `applyApprovedChange` is reachable only from U6's module, never from a route or tool (C7, BR2.1) | Lint rule on the module boundary; a test that no route calls it directly |
| NFR5.3 | Type, field, link, owner and applies-to values are validated at the boundary before any write (BR1.1 to BR1.4, BR3.1 to BR3.4, BR5.1, BR8.5); invalid input answers `422` naming the field | Tests per rule with invalid input |
| NFR6.1 | A source the reader may not see shows "restricted", never its excerpt (BR8.1, FR12.2); logs and errors carry ids only, never item content (U1 NFR6.1) | Tests: a Contributor reading an Admin-only source sees "restricted"; marker text in content never appears in logs |
| NFR9.1 | Item versions, links' added and removed markers, ownership changes, confirmations and type versions are insert-only for the `api` role, and a trigger refuses `UPDATE` and `DELETE` for every role except `ce_migrate` (BR2.2) | Tests as `ce_api`: update and delete on each table get "permission denied"; no route or tool offers them |
| NFR9.2 | No delete of items exists; archiving is the only removal (BR4.3) | The OpenAPI and MCP documents list no item delete |
| NFR14.1 | Every new U3 table (item types, link types, ownership changes, confirmations, the search column's table) has row-level security on the organisation; search and traversal SQL run under it, never under the system role (Q2) | Test as `ce_api` with A set: no B row from any table, search or traversal |
| NFR14.2 | Every new U3 route and job type has an isolation test acting as organisation B on A's data (U2's harness) | CI check from U2 |
| NFR14.3 | The governing context and approvers returned for an item never include another organisation's people or contexts (BR6.3 to BR6.5) | Test: a context chain cannot reach another organisation's context; approvers are all in the item's organisation |

## Threats considered

| Threat | Covered by |
|---|---|
| A history entry is changed to hide a change | NFR9.1 |
| Someone writes approved knowledge without a decision | NFR5.2 |
| Another organisation's knowledge leaks through search or traversal | NFR14.1 to NFR14.3 |
| Sensitive source text shown to the wrong role | NFR6.1 |
| A crafted context chain loops forever or escalates approvers | BR3.4 lock and loop check, BR6.3 walk limit, NFR14.3 |

## Sources
- `../functional-design/rules.md`, `../functional-design/functional-spec.md`.
- `inception/requirements-analysis/requirements.md` (NFR5, NFR6, NFR9, NFR14).
- `inception/contract-design/contract-summary.md` (C7).
- `nfr-requirements-questions.md` Q1, Q2 and summary.
