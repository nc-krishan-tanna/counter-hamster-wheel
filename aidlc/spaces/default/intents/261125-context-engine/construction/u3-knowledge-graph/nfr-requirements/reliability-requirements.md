# Reliability Requirements — U3 knowledge graph

Requirement NFR10 (`inception/requirements-analysis/requirements.md`): no approved change is lost if a service stops mid-write. Rules are in `../functional-design/rules.md`.

| ID | Requirement | Pass/fail check |
|---|---|---|
| NFR10.1 | Applying a change (version, current pointer, links, review date) is one transaction; a crash leaves the old state or the new, never a mix (BR2.1) | Test killing the transaction after each part |
| NFR10.2 | A proposal whose base version moved is refused, never applied over the newer version (BR2.1) | Concurrency test with two approvals on one item |
| NFR10.3 | The deactivation job is idempotent and takes the item lock, so a repeat or a run beside an approval changes nothing extra (BR5.0, BR5.2) | Test: run the job twice and alongside an approval |
| NFR10.4 | Two "in context" changes at once cannot form a loop (BR3.4 organisation context lock) | Concurrency test with A-in-B and B-in-A |
| NFR10.5 | U3 has no outbound calls; reading and approvals never depend on the AI model or connections | Code review; readiness depends only on the database (C8) |

## Sources
- `inception/requirements-analysis/requirements.md` (NFR10).
- `../functional-design/rules.md` (BR2.1, BR3.4, BR5.0, BR5.2).
