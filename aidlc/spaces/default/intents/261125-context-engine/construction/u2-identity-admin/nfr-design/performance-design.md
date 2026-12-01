# Performance Design — U2 identity, admin and organisations

How U2 meets `../nfr-requirements/performance-requirements.md`. Request steps are those in `security-design.md`.

| Requirement | Design |
|---|---|
| NFR2.1 Access check at most 5 ms p95 | Organisation lookup by address: one indexed query on `organisations(address)`. Principal: one query joining `user`, `group_members` and `groups` on indexed `(organisation_id, user_id)`, returning own role, group roles and status together. No cache, so role changes apply at once (BR3.3); at 100 people the rows are in PostgreSQL's buffer cache. The check's duration is a histogram metric (`observability-design.md`) |
| NFR2.2 Password sign-in at most 1 s p95 | Better Auth's password hashing (scrypt) dominates; the 300 ms minimum refusal time sits well inside the budget. The invitation lookup is one indexed query on `invitations(organisation_id, email)` |
| NFR2.3 Admin pages at most 1 s p95 | Cursor pagination (C1 rule, 50 per page, at most 200) on indexed keys: people by `(organisation_id, display_name, user_id)`, Admin activity and support log by `(organisation_id, occurred_at desc, id)` |
| NFR2.4 Email handed over within 1 minute | `email.send` jobs are enqueued in the request's transaction and taken by the worker's pg-boss poller every 2 seconds; one HTTP call to the provider with a 10-second timeout |

Database connections reuse U1's pool per role; U2 adds no pool except Tenancy's small `ce_system` pool (2 connections), used only for cross-organisation lookups.

## Sources
- `../nfr-requirements/performance-requirements.md` (NFR2.1 to NFR2.4).
- `security-design.md`; `inception/contract-design/contract-summary.md` (C1 pagination, C3).
