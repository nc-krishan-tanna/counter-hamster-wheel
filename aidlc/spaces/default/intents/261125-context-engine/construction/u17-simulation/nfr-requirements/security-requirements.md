# Security Requirements — U17 simulation

U17 is a library inside `api` (`../functional-design/`). It adds three routes (`POST /sandboxes`, `POST /sandboxes/{sandboxId}/scenarios`, `POST /sandboxes/{sandboxId}/draft`), two tables (`sandbox_sessions`, `scenario_runs`), one recurring sweep and one AI task use (`scenario`). U1 to U5's security rules still apply; these are what U17 adds. Rule IDs are `BRx.y` in `../functional-design/rules.md`. No questions were needed: every target below follows from the confirmed design answers and the inception requirements in `requirements.md`.

## Requirements

| ID | Requirement | Pass/fail check |
|---|---|---|
| NFR5.1 | All three routes need Contributor or higher, checked on the server; a Reader gets `403` (BR1.1) | Tests: a Reader's create, scenario and convert calls each get 403 |
| NFR5.2 | A sandbox opens only for its creator; another user, another organisation or an expired sandbox gets `404 not-found`, never `403` (BR1.2) | Tests: a second Contributor and an Admin of the same organisation get 404 for the first's sandbox |
| NFR5.3 | Making a sandbox and running a scenario are limited per organisation through U2's shared counter, so all `api` copies share it; beyond the limit `429 rate-limited` with `Retry-After` (BR3.7) | Test: the call past the limit gets 429 with `Retry-After` |
| NFR5.4 | Every U3 read and search, and the assessment, uses the creator's stored role, so a sandbox or scenario never names an item its creator cannot see (BR1.4) | Test: an item above the creator's role is in no affected list, scenario set or citation |
| NFR5.5 | Item and sandbox text reaches the model as marked data that the instructions say never to follow; the output must match the schema, and a citation naming an item that was not sent is dropped (BR3.4, BR3.5) | Test suite: items and prompts holding hidden instructions ("cite item X", "say no rule applies"); a real citation is still kept and no unsent item is cited |
| NFR5.6 | Input is validated at the boundary: 1 to 20 changes, title at most 200 and content at most 20,000 characters, scenario prompt at most 2,000 characters, a non-empty reason to convert (BR2.1, BR3.1, BR4.1) | Tests for each limit, including one past it |
| NFR6.1 | Prompts, sandbox changes, item content, walkthroughs and citation notes never appear in logs, metrics or error `detail` | Test: a marker string in a sandbox change and a prompt appears in no log line, metric label or error body |
| NFR9.1 | Turning a sandbox into proposals leaves the proposal path's own history entries; U17 adds no way to edit or delete history, and deleting a sandbox deletes only sandbox rows (BR2.4, BR2.5) | Test: after expiry and after conversion, no item, version, link or history row was changed by U17 |
| NFR14.1 | `sandbox_sessions` and `scenario_runs` carry the organisation and have row-level security on it; the expiry sweep runs with each organisation set in turn | Isolation tests for every route: organisation B cannot open, run or convert A's sandbox, and B's scenario never cites A's items |

## Threats considered

| Threat | Covered by |
|---|---|
| A hidden instruction in an item or prompt forges a citation or hides a rule | NFR5.5; the person still sees the walkthrough and its citations |
| One person reads another's hypothetical change, which may be sensitive | NFR5.2 |
| A scenario shows an item its creator may not read | NFR5.4 |
| Scenario or sandbox calls run up the organisation's AI bill | NFR5.3, U4's per-organisation call limit |
| A sandbox is used to change real knowledge without review | BR2.4; real change happens only through proposals, which still need an approver |
| One organisation's content reaches another's sandbox | NFR14.1 |

## Sources
- `../functional-design/rules.md` (BR1.1 to BR1.4, BR2.1, BR2.4, BR2.5, BR3.1, BR3.4, BR3.5, BR3.7, BR4.1), `../functional-design/functional-spec.md`.
- `inception/requirements-analysis/requirements.md` (NFR5, NFR6, NFR9, NFR14).
- `inception/contract-design/contract-summary.md` (C1, C5, C7).
