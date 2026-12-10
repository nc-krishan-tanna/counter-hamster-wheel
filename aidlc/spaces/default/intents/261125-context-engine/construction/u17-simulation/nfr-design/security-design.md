# Security Design — U17 simulation

How U17 meets `../nfr-requirements/security-requirements.md` and `../nfr-requirements/tech-stack-decisions.md`. No questions were needed: each choice follows the confirmed design answers and the patterns U1 to U8 already use in `api`. Rule IDs are `BRx.y` in `../functional-design/rules.md`. This design also settles points the NFR Requirements review left open (limits, the expiry sweep, metric names, the model timeout) and two points the Functional Design review left open (the created-item id and the repeat lookup); they are marked below.

## Design by requirement

| Requirement | Design |
|---|---|
| NFR5.1 | One role check at the top of each of the three route handlers, using U2's `Access.check` with the request's principal; Readers get `403`. No route logic runs before it. |
| NFR5.2 | Every sandbox read is `WHERE sandbox_id = $1 AND user_id = $creator AND expires_at > now()` under the organisation's row-level security; no row means `404 not-found`, so a different user, a different organisation and an expired sandbox are indistinguishable. |
| NFR5.3 | **Limits (settles the review's open point).** Making a sandbox counts as one hit on the existing `assessment_preview` limit (30 a minute per organisation, in `api/src/access/rate-limits.ts`), so previews and sandboxes share one budget. Scenario runs get a new limit `scenario_run`: 10 a minute per organisation, in the same table of limits and the same shared counter. Beyond either, `429 rate-limited` with `Retry-After`. |
| NFR5.4 | The creator's role is stored on the sandbox at creation. Every U3 read and search, the assessment and the scenario set are built with that stored role, never the role of whoever calls later. |
| NFR5.5 | Items, sandbox text and the prompt are put in the model call as marked data blocks with an instruction never to follow them, through U4's `promptWithData`. The output schema is `{ walkthrough, citations[{ itemId, note? }] }`; citations are filtered to the set that was sent (BR3.5) before anything is stored. |
| NFR5.6 | Request schemas (zod) at the route: counts and lengths from BR2.1, BR3.1 and BR4.1, plus one change per item. A failure is `422 validation-failed` naming the field. |
| NFR6.1 | U17 logs only ids, counts, status and duration. Metrics carry no organisation, item or text label. Error `detail` is built from fixed messages. |
| NFR9.1 | U17's only writes outside its own tables are the proposals raised on conversion, through the proposal path. Deleting a sandbox deletes only `sandbox_sessions` and `scenario_runs` rows. |
| NFR14.1 | Both tables carry `organisation_id` with a row-level security policy on it, the same as U1's tables. The expiry sweep lists organisations and deletes inside one organisation transaction each, so it never crosses organisations. |

## Settled points

| Point | Decision |
|---|---|
| Created-item id (Functional Design review) | The sandbox gives each created item a fresh id when it is made. The proposal path's inside-a-transaction part accepts an optional caller-supplied id for a create (it generates one itself when none is given), so today's callers behave exactly as before and a converted create keeps the id the walkthrough cited. |
| Repeat of a conversion (Functional Design review) | Each proposal's key is `<Idempotency-Key>:<position>` and its request hash is a hash of the sandbox id (from the path), the reason and the position. A repeat first looks up position 0, then 1, 2 and so on, until none is found, and returns what it finds without opening the sandbox. A different reason or sandbox under the same key gives the proposal path's own `409 conflict`. |
| Expiry sweep (NFR Requirements review) | Not a job-queue job: the queue's scheduler is off. A timer started from `api`'s `main.ts`, in the same way as the freshness and ingestion timers, deletes expired sandboxes every 10 minutes. Two `api` copies may both run it; the delete is a single idempotent statement per organisation, so no lock is needed. A missed or late sweep never shows an expired sandbox, because every read checks `expires_at` itself (NFR5.2). |
| Metric names | `ce_sandbox_created_total`, `ce_scenario_duration_seconds{status}` and `ce_scenario_citations_dropped_total`, with the existing `ce_` prefix and no organisation label. |
| Model timeout | U4's 30-second timeout and its `unavailable` result are used as they are; a scenario that times out returns the `unavailable` run (BR3.6). A test with the stub provider set to time out checks it. |

## Threats

The threat table of `../nfr-requirements/security-requirements.md` is unchanged; each row is covered by the line above that names its requirement.

## Sources
- `../nfr-requirements/security-requirements.md`, `../nfr-requirements/tech-stack-decisions.md`.
- `../functional-design/rules.md` (BR1.1 to BR1.4, BR2.1, BR3.4, BR3.5, BR3.6, BR4.1, BR4.3), `../functional-design/functional-spec.md`.
- `inception/contract-design/contract-summary.md` (C1, C5, C6, C7).
