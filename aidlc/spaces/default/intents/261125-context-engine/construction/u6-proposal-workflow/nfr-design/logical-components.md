# Logical Components — U6 proposal workflow

U6 is the ProposalWorkflow building block of `inception/domain-design/components.md`, inside `api`, with one extra runner. It adds no container.

| Component | Responsibility | Failure domain |
|---|---|---|
| Routes (`api/src/proposals/routes.ts`) | The C1 proposal, draft, support, gap and settings routes; authentication, rate limits, ETags | a request |
| Domain services (`propose`, `decide`, `resubmit`, `withdraw`, `support`, `drafts`, `gaps`) | One transaction per action; lock order; authorise inside the lock | one proposal and its items |
| Approval routing (`parties.ts`) | Works out and replaces the parties from U3's `approversFor` (the table in `security-design.md`) | one proposal |
| Reroute hook (`reroute.ts`) | Called by U3's deactivation handler for the items it changed | the items of one deactivation job |
| Reassess runner (`proposal.reassess`) | Assesses a revision through U5 and stores it; retries on its own runner | AI model outages only; never a request, never `user.deactivated` |
| Repository (`repo/proposals.ts`, `approvals.ts`, `drafts.ts`, …) | Kysely reads and writes with the grants of `security-design.md` | the database |
| U3 writer and reader (existing) | Applies approved changes; answers who may approve (with the additive changes in the functional spec) | U3's own |
| U5 `assess` (existing) | The impact assessment | a call that may be unavailable |

Shared resources: the PostgreSQL database and its `rate_limit_counters`, the pg-boss queue (enqueued inside the proposal transaction), and `api`'s metrics registry. Blast radius: a database outage stops every action (as for the rest of `api`); an AI outage stops only new assessments, and approvals, browsing and answering continue (NFR10.2).

## Sources
- `../nfr-requirements/` (all six requirement files and `tech-stack-decisions.md`).
- `../functional-design/functional-spec.md`, `inception/contract-design/contract-summary.md` (C1, C3, C7), `inception/domain-design/components.md`.
