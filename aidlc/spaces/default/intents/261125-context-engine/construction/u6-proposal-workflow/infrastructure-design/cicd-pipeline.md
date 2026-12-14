# CI/CD Pipeline — U6 proposal workflow

U6 changes nothing in the pipeline's shape: no new container, image, volume, port, secret or outbound connection (NFR12.1). It runs inside `api`, with one more job runner in `api`'s `main.ts`. The existing pipeline is U1's and U2's (`.github/workflows/ci.yml`, `deploy.yml`, `release.yml`) plus later Units'; this file lists only what U6 adds. No questions were needed: every point follows `../nfr-design/`.

## Database and queue

| Where | What U6 adds |
|---|---|
| `db/src/migrations/` | One migration: widens the `proposals` and `decisions` checks; relaxes the `item_versions.owners` check for an approved create with no owners (BR1.5); adds `approval_parties`, `approvals`, `change_requests`, `supports`, `reassessment_links`, `drafts`, `gap_requests`, `support_settings` and the new `proposals` columns; adds the indexes of `../nfr-design/performance-design.md`; backfills parties for existing open proposals. Every new table has `organisation_id` and `organisation_only` row-level security |
| `db/src/grants.ts` | The grants of `../nfr-design/security-design.md`: insert-only history tables with the `insert_only` trigger pair, column-level `UPDATE` on `proposals`, nothing for `ce_worker` |
| `db/src/queues.ts` | `proposal.reassess` added to `JOB_TYPES` and `QUEUE_OPTIONS` (5-minute expiry, default retries); queues are created from this list at start-up |
| Deploy | Runs through the existing `migrate` step and its preflight; nothing new |
| Rollback | Redeploy the previous image tag. Older code ignores the new tables and columns. Two cautions, both disclosed: older code rejects the widened `status` and `kind` values (a `changes-requested` or `reassess` proposal left behind is invisible to it, not corrupted), and queued `proposal.reassess` jobs stay in the queue until a release that has the runner returns |

## Tests in CI

| Stage | U6 adds | Gate |
|---|---|---|
| Unit and integration (existing test job, real PostgreSQL) | Parties per rule, the satisfied rule (an ownerless item never applies without approval), decisions with the new ETag, request changes, resubmit and rebase, override, withdraw, support and the re-assess request, drafts, gap requests, the reroute after a person leaves, and the assessment job with the stub provider. Written tests first | Fails the job; part of the 80% line coverage |
| Concurrency suite (same job) | Ten parallel actions on one proposal; two parallel supports at the threshold; two `api` copies deciding together | Fails the job |
| Migration test (same job) | Runs the migration on a database seeded with open, approved and rejected proposals; existing proposal tests pass before and after | Fails the job |
| Existing proposal and U3 tests (same job) | U3's `approversFor`, `applyApprovedChange` and deactivation handler keep their current tests, with the additive changes tested on top | Fails the job |
| Isolation check (same job) | Every new U6 route added to the route list; a second organisation never reads, decides, supports or drafts against the first one's proposals, drafts or gap requests | Fails the job, as for every route |
| Schema checks (same job) | Grants on the history tables, `ce_worker` holding nothing, row-level security on every new table | Fails the job |
| OpenAPI (existing breaking-change check, CI only) | `api/openapi/v1.yaml` gains the new routes and fields; the new status and kind values are additive | Fails the check on a breaking change; not run locally |
| Secrets | None: U6 uses U4's stub provider, so no model key is in CI | — |

## Observability

The `ce_` metrics of `../nfr-design/observability-design.md` appear on `api`'s existing metrics endpoint; no dashboard, alert or scrape change in U6. The `proposal.reassess` runner starts from `main.ts` after the others and stops before them; it needs no new setting.

## Sources
- `../nfr-design/logical-components.md`, `../nfr-design/security-design.md`, `../nfr-design/reliability-design.md`.
- `../nfr-requirements/tech-stack-decisions.md`.
- `../functional-design/functional-spec.md`.
