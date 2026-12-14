# Performance Design — U6 proposal workflow

How `../nfr-requirements/performance-requirements.md` is met.

## Budgets

| Operation | Budget (p95) | How |
|---|---|---|
| Raise a proposal (NFR1.1) | 1 s | One transaction: validate, insert the proposal and its parties, enqueue `proposal.reassess`. No AI call in the request (`reliability-design.md`) |
| Decide and apply (NFR1.2) | 1 s | Locks, one approval insert, U3's apply (500 ms budget), sibling marking by one update |
| Inbox page (NFR1.3) | 300 ms | One query joining `proposals` to open `approval_parties` for the caller's ownership; keyset pagination on `(created_at, proposal_id)`; the first page is 50 |
| Proposal page (NFR1.4) | 300 ms | Four indexed reads by `proposal_id` (parties, approvals, supports for weight, change requests) run together, not one after another |
| Parties (NFR1.5) | 100 ms | One U3 `approvalPartiesFor` call per affected item (at most two), each already budgeted at 50 ms |
| Reroute (NFR1.6) | 10 s for 200 proposals | One query finds the waiting proposals of an item; parties are replaced in batches of 50 |

## Indexes (also NFR4.3)

| Table | Index | Serves |
|---|---|---|
| `proposals` | `(organisation_id, created_at desc, proposal_id)` and `(organisation_id, status)` | inbox: one keyset order over all statuses (created time, then id), filtered by status; the second index serves counts |
| `proposals` | `(organisation_id, proposer_id, status)` | "my proposals" |
| `approval_parties` | `(organisation_id, owner_kind, owner_ref)` where `satisfied_by_approval_id` is null | "mine" filter |
| `approval_parties` | `(organisation_id, proposal_id, revision)` | decide and the proposal page |
| `approvals` | unique `(proposal_id, revision, approver_id)` | one approval per person per revision |
| `supports` | unique `(proposal_id, user_id)` | one support; weight count |
| `change_requests` | `(proposal_id, revision)` | the proposal page and the history |
| `drafts` | `(organisation_id, user_id, updated_at)` | the person's drafts |
| `gap_requests` | `(organisation_id, status, created_at)` | the gap inbox |

"Mine" for a group owner uses the person's group ids, read once per request from U2's membership table, then matched with `owner_ref = any(...)`.

## No cache

Nothing is cached: ownership and parties must be current inside the lock, and every budget above is met by indexed reads. Weight is counted on read (at most 20 supports, NFR4.2).

## Sources
- `../nfr-requirements/performance-requirements.md` (NFR1.1 to NFR1.6) and `scalability-requirements.md` (NFR4.3).
- `../functional-design/functional-spec.md` (W1, W2, W4).
