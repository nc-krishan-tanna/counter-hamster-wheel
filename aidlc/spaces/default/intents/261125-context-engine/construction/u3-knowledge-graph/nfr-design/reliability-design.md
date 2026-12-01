# Reliability Design — U3 knowledge graph

How U3 meets `../nfr-requirements/reliability-requirements.md`. Rules are in `../functional-design/rules.md`.

| Requirement | Design |
|---|---|
| NFR10.1 One transaction per change | `applyApprovedChange` runs inside U6's decision transaction (the caller's), so the decision and the change commit together or not at all |
| NFR10.2 No overwrite of a newer version | The item row is locked `FOR UPDATE`; if its current version is not the proposal's base version, U3 raises `proposal-out-of-date` and writes nothing |
| NFR10.3 Deactivation job | The `user.deactivated` handler locks each affected item row, records an ownership change only if the person is still in the current owners (BR5.0), and notifies once per item that became unowned; a repeat finds nothing to do |
| NFR10.4 No context loops | The organisation context advisory lock (`security-design.md`) serialises "in context" changes before the loop check |
| NFR10.5 No outbound calls | U3 calls only the database and in-process U2 and U7 interfaces; U7's `Notify` writes in the caller's transaction and enqueues delivery, so U3 never waits on a network |

## Sources
- `../nfr-requirements/reliability-requirements.md`, `../functional-design/rules.md`.
- `inception/contract-design/contract-summary.md` (C3, C7).
