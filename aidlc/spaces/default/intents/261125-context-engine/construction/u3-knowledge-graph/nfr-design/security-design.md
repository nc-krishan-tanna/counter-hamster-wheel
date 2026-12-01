# Security Design — U3 knowledge graph

How U3 meets `../nfr-requirements/security-requirements.md`. U3 adds no new entry point: every U3 route runs through U2's request pipeline (`../../u2-identity-admin/nfr-design/security-design.md`, route class "organisation, signed in"). Rules are `BRx.y` in `../functional-design/rules.md`; answers `Q<n>` in `nfr-design-questions.md`.

| Requirement | Design |
|---|---|
| NFR5.1 Role checks | Every U3 route declares its action (`items.read`, `items.search`, `graph.read`, `history.read`); U2's `Access.check` allows reads to Readers and above. U3 exposes no write route: writes come only from U6 |
| NFR5.2 Only U6 writes | `KnowledgeGraphWriter` is exported from `api/src/knowledge-graph/index.ts` to U6's module only; the C7 module-boundary lint rule forbids importing it from routes, MCP tools or other units |
| NFR5.3 Validation at the boundary | `applyApprovedChange` validates every change against the item type version (fields), link types, owners (U2's `canOwn`, active people only), applies-to entries and context rules before writing (BR1, BR3, BR5.1, BR6.2, BR8.5); failures raise `422 validation-failed` naming the field, so U6 can show it on the proposal |
| NFR6.1 Restricted sources, no content in logs | Item read asks U2's settings for the sensitive-content policy and the reader's role, and replaces a hidden source's excerpt with `restricted`. U3 logs ids and codes only, using U2's pino serializer |
| NFR9.1 Insert-only history | `item_versions`, `ownership_changes`, `review_confirmations`, `item_type_versions`, `link_type_versions`: `ce_api` has `SELECT, INSERT` only. `links`: `SELECT, INSERT, UPDATE (removed_in_version_id, removed_at)` only. A trigger refuses `UPDATE` and `DELETE` on the insert-only tables for every role except `ce_migrate` (the U2 pattern). `api` and `worker` connect only as `ce_api` and `ce_worker` (U1's config check refuses any other user name in their URLs) |
| NFR9.2 No delete | No delete route or tool; `items` has no `DELETE` grant for `ce_api` |
| NFR14.1 Isolation | Every new table has U1's row-level security policy on `organisation_id`; search, traversal and the context walk are SQL run on the request's organisation-set connection; U3 never uses the `ce_system` pool |
| NFR14.2 Isolation tests | Each new route and the `user.deactivated` handler get a U2-harness isolation test |
| NFR14.3 Context chain stays inside the organisation | "In context" links have a composite foreign key `(organisation_id, item_id)` on both ends, so a link can never point into another organisation; the context walk runs under row-level security |
| BR3.4 Loops under concurrency | Applying any "in context" change first takes `pg_advisory_xact_lock(hash(organisation_id, 'context'))`, then runs the loop check, so two such changes in one organisation run one after the other |

## Sources
- `../nfr-requirements/security-requirements.md`, `../functional-design/rules.md`.
- `../../u2-identity-admin/nfr-design/security-design.md` (pipeline, insert-only pattern).
- `inception/contract-design/contract-summary.md` (C7).
