# Scalability Design — U6 proposal workflow

How `../nfr-requirements/scalability-requirements.md` is met.

- **Stateless (NFR4.1).** U6 keeps nothing in `api`'s memory except the runner's job loop. Locks are PostgreSQL row locks in the fixed order of `reliability-design.md`; rate limits are rows in `rate_limit_counters`; the reassess job is picked up by whichever `api` copy's runner takes it, and its idempotency key makes a duplicate harmless. Test: two `api` copies decide one proposal at once; one gets "already decided".
- **Size (NFR4.2).** The indexes of `performance-design.md` keep the inbox, the proposal page and the reroute within budget at 2,000 open and 100,000 stored proposals, 10 approvals and 20 supports on one proposal. Approvals and parties are small rows keyed by proposal; nothing is read across all proposals except the inbox, which is index-bounded and paged.
- **Inbox (NFR4.3).** The "mine" filter reads only open parties through the partial index; a query-plan test asserts the index is used.
- **Supporters and re-assess (NFR4.4).** The support step reads only that proposal's supports (index on `proposal_id`); the unique link row makes the re-assess request once-only.
- **Failure domain.** A slow AI model affects only the `proposal.reassess` runner, which is separate from the runner that handles `user.deactivated` and from request handling.

## Sources
- `../nfr-requirements/scalability-requirements.md` (NFR4.1 to NFR4.4).
- `../functional-design/rules.md` (BR2.9, BR5.1, BR8.3, BR8.5).
