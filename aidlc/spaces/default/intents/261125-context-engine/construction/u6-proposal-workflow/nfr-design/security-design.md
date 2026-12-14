# Security Design — U6 proposal workflow

How the requirements in `../nfr-requirements/security-requirements.md` are met, and how this stage settles the points the two earlier reviews left open (`../functional-design/reviews/review-02.md`, `../nfr-requirements/` review). Rule IDs are `BRx.y` in `../functional-design/rules.md`.

## Who may do what (NFR5.1, NFR5.3)

A single `authorise` step in the domain layer, called inside the transaction after the locks are taken, so a change of role or ownership between loading a page and acting is seen:

| Action | Allowed |
|---|---|
| Raise, draft, resubmit | Contributor or higher user; a service account with a Contributor role may raise and may resubmit or withdraw its own |
| Decide, override | A user only. A service account can never decide, support or override (BR2.1) |
| Support | Any member user (a user, never a service account) |
| Withdraw | The proposer; an Admin when the proposer is deactivated (BR2.11) |
| Settings | Admin |

The caller's identity comes from the session; fields naming another approver are ignored.

## Parties per context rule (settles review findings R-01 and the NFR Design review's first Major)

U3's `approversFor` returns only people (already expanded), the rule, `governingContextId` and `unowned`; it does not say which owner entry each person came from. So this stage asks for one more additive U3 operation, `approvalPartiesFor(trx, target)`, built on the same code path so the two can never disagree. It returns `{ rule, governingContextId, contextItemId, itemParties, contextParties, unowned }`, where each party is `{ ownerKind, ownerRef, people }` with `people` the active people behind that entry (groups expanded). `contextItemId` is the context whose owners were used: the governing context, or, when no context has a rule, the nearest live context (this is what `approversFor` already does). Entries with no active people (an emptied group, an agent-only entry) are dropped, never turned into a party nobody can satisfy.

U6 builds the parties from it:

| Rule | Parties |
|---|---|
| `item-owners-only` | `itemParties` |
| `context-owners-only` | `contextParties` (the item's own owners are not parties) |
| `item-or-context-owners` | `itemParties`, plus one `context` party whose people are the context owners and whose `ownerRef` is `contextItemId`. A context owner's approval satisfies the whole item; otherwise every item party must approve |
| `unowned` is true, or every list above came out empty | One `pool` party, satisfied by anyone `approversFor` lists (its `approvers` already fall back to the Approvers and Admins when nobody is behind the owners) |

`ApprovalParty.ownerKind` allows `person`, `group`, `context` and `pool`. A proposal's re-assess request and the "held back" test use `contextItemId`, not `governingContextId`, so the no-rule fallback still has a target. An item is satisfied when it has at least one non-context party and all of them are satisfied, or when its context party is. An item with no non-context parties and no context party always has a `pool` party, so an item can never be satisfied with no approval (tested: an item whose owners are all inactive, under a context with owners, needs the context party or the pool). A link proposal has the parties of both ends and is applied when every affected item is satisfied. A person who can satisfy several parties approves them all in one decision.

## Decisions are bound to what was seen (NFR5.2)

The proposal ETag is `"<id>:<status>:<revision>:<approvals>"`. Resubmission, rebase, an approval or a status change all change it. The same authorise step re-reads the parties inside the lock, so an approval is never applied from a stale party set.

## Idempotency and limits (NFR5.4, NFR5.7)

`Idempotency-Key` is required on `POST /proposals`, `POST /gap-requests`, draft submission and (system) re-assess requests. New `LIMITS` entries in `api/src/access/rate-limits.ts`, per organisation, counted in `rate_limit_counters`:

| Name | Window | Max | Covers |
|---|---|---|---|
| `proposal_raise` | 60 s | 600 | Proposals, including bursts from extraction and agents, so a source import is not refused (U8 retries a `429`) |
| `draft_write` | 60 s | 120 | Saving and submitting drafts |
| `proposal_act` | 60 s | 300 | Decisions, support, withdrawals, resubmissions, gap acceptance |

## Text is data (NFR5.5, NFR6.1)

Reasons, comments, drafts and gap questions are stored as text, cut to the limits of the requirement, and never used to choose approvers or outcomes. The re-assess request copies supporters' comments into its `changes` as quoted data, never as instructions. Logs and metrics carry ids and counts only; a test puts a marker string in every input and searches log output, metrics and error bodies for it.

## System actor (NFR5.8)

Re-assess requests are raised with proposer id `system`, proposer kind `system`, origin `system` and idempotency key `reassess:<originalProposalId>`. There is no user row, token or role for it; `authorise` treats `system` as unable to act on any route, and its proposals can only be decided by their parties.

## History and grants (NFR9.1, NFR14.1; settles the grants Major)

- `approvals`, `change_requests`, `supports`, `decisions`: `GRANT SELECT, INSERT` to `ce_api` and the `insert_only` trigger pair (`BEFORE UPDATE OR DELETE`, and `BEFORE TRUNCATE`) that migrations 0009 and 0013 already attach to history tables. U6 has no support withdrawal (the functional design has none), so `supports` stays one row per person and proposal.
- `approval_parties`: derived state, replaced on resubmission, rebase and reroute, so it gets `SELECT, INSERT, UPDATE (satisfied_by_approval_id), DELETE`. Who was ever a party is not lost: each `approvals` row records the party it satisfied.
- `proposals`: today `ce_api` has `UPDATE (status)` only. The migration adds a column-level `UPDATE` for each column U6 changes: `revision`, `changes`, `assessment`, `assessment_revision`, `updated_at` (named explicitly in `db/src/grants.ts`, not a table-wide grant).
- `drafts`: `SELECT, INSERT, UPDATE, DELETE` (a person's own draft). `gap_requests`: `SELECT, INSERT, UPDATE (status, resolution_reason, resolved_by, resolved_at, draft_id)`. `support_settings`: `SELECT, INSERT, UPDATE`. `reassessment_links`: `SELECT, INSERT`.
- Every new table has the organisation column and `organisation_only` row-level security through `enableOrganisationPolicy`. `ce_worker` gets nothing.
- `item_versions.owners`: the migration relaxes its "at least one owner" check to allow an empty list only for a version written by an approved create with no owners (BR1.5), keeping the check for every other version; the writer's matching rule changes the same way. A schema test covers both.

## Sources
- `../nfr-requirements/security-requirements.md` (NFR5.1 to NFR5.8, NFR6.1, NFR9.1, NFR14.1).
- `../functional-design/rules.md`, `../functional-design/functional-spec.md`, `../functional-design/entities.md`.
- `inception/contract-design/contract-summary.md` (C1 decision, support and settings routes).
