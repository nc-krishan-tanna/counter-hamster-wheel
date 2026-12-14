# Security Requirements — U6 proposal workflow

U6 decides who may change approved knowledge, so these requirements protect the approval rules themselves. Rule IDs are `BRx.y` in `../functional-design/rules.md`; NFR IDs are from `requirements.md`.

| ID | Requirement | Pass/fail check |
|---|---|---|
| NFR5.1 | Every U6 route checks the caller's role and relationship to the proposal on the server, never from the request body: raise (Contributor or higher, BR1.1), decide (a party's person or an Admin, BR2.1), resubmit and withdraw (the proposer, BR2.7, BR2.8; an Admin for a departed proposer, BR2.11), drafts (the creator, BR1.7), support (any member, BR8.1), settings (Admin, BR8.4) | Route tests for each role against each route; a Reader and a non-party get the refusals in `rules.md` |
| NFR5.2 | The decision is bound to what the decider saw: the proposal ETag carries id, status, revision and approval count, and a stale ETag is refused (BR2.9). A decision on a proposal whose revision changed since the decider loaded it cannot apply the new text | Test: approve with the revision-1 ETag after a resubmission returns 412 |
| NFR5.3 | An approval is always recorded against the decider's own identity from the session; a request cannot name another approver. An Admin override needs a reason and records who was overridden (BR2.5) | Tests: body fields naming another user are ignored; override without a reason is refused |
| NFR5.4 | Every request has an `Idempotency-Key` where the contract requires one (proposals, gap requests); the same key from the same caller returns the first result, and the same key with a different request is a conflict | Test for each route with a key |
| NFR5.5 | Text in proposals, comments, reasons, drafts and gap questions is stored and returned as data; it never changes who may approve or which proposal is decided, and it is cut to the length limits of the contract (reason 2,000, comment 2,000, gap question 2,000, title 200, content 20,000 characters) | Tests with oversized and instruction-like text; limits give 422 |
| NFR5.6 | A caller in another organisation cannot read, decide, support, withdraw or draft against any proposal, draft or gap request (same 404 as a missing one) | Isolation test for every U6 route and table (NFR14.1) |
| NFR5.7 | Rate limits per organisation on the new write routes: 120 proposals and drafts a minute and 300 supports and decisions a minute, then `429` with `Retry-After`, using U2's limiter | Test beyond each limit |
| NFR5.8 | The system actor that raises re-assess requests (BR8.3) has no sign-in, no role and no token; it can only be created by the support step inside the transaction | Test: no route accepts it as a caller |

## Privacy and accountability
| ID | Requirement | Pass/fail check |
|---|---|---|
| NFR6.1 | Logs and metrics carry ids, counts and statuses only, never proposal text, reasons, comments, drafts or gap questions | Test: marker strings in each input appear in no log line, metric or error |
| NFR9.1 | History cannot be edited or deleted by any role: decisions, approvals, change requests, supports and withdrawals are append-only, `ce_api` has no UPDATE or DELETE grant on them, and a draft is the only thing a person can delete (BR1.7) | Schema test on grants for `approvals`, `change_requests`, `supports`, `decisions` |
| NFR14.1 | Every new table has the organisation column, row-level security and isolation tests, and `ce_worker` holds no grant except where the reassess job needs one (decided in NFR Design) | Schema and isolation tests |

## Sources
- `inception/requirements-analysis/requirements.md` (NFR5, NFR6, NFR9, NFR14, FR3.x).
- `../functional-design/rules.md` (BR1.1, BR1.7, BR2.1 to BR2.11, BR8.1, BR8.3, BR8.4).
