# CI/CD Pipeline — U14 knowledge query

U14 changes nothing in the pipeline's shape: no new container, image, volume, port, secret or outbound connection (NFR12.1). The existing pipeline (`.github/workflows/ci.yml`, `deploy.yml`, `release.yml`) builds, tests and deploys `api` on every merge to `main`, and a version tag publishes the images. This file lists only what U14 adds.

## Database and queue

| Where | What U14 adds |
|---|---|
| `db/src/migrations/` | One migration: `conversations`, `conversation_messages`, `life_summaries`, `ask_settings` with `organisation_id`, `organisation_only` row-level security and the indexes of `infrastructure-specification.md` |
| `db/src/grants.ts` | Select, insert, update and delete on the four tables for the `api` role; nothing for `ce_worker` |
| `db/src/queues.ts` | `conversation.expire` in `JOB_TYPES` and `QUEUE_OPTIONS` |
| Deploy | Runs through the existing `migrate` step; nothing new |
| Rollback | Redeploy the previous image tag. Older code ignores the new tables; queued `conversation.expire` jobs wait until a release with the runner returns, and reads still hide expired conversations once it does |

## Tests in CI

| Stage | U14 adds | Gate |
|---|---|---|
| Unit and integration (existing test job, real PostgreSQL) | Search labels and role filter, answer with citations, no-match, every `unavailable` path, the request deadline and per-call budgets, the ask pool being full, conversation turns, draft on yes, the turn transaction, life summaries and their history mark, Ask settings, the expiry job and its rerun. Written tests first | Fails the job; part of the 80% line coverage |
| Prompt-injection suite (same job) | Items and questions holding hidden instructions; no unsent item cited; approvers from the record | Fails the job |
| Concurrency (same job) | Two turns on one conversation at once; the 200-message limit; two `api` copies sharing the rate limit | Fails the job |
| Isolation check (same job) | Every new route added to the route list; organisation B never searches, cites, summarises, reads or expires A's data | Fails the job |
| Log check (same job) | A marker string in a question and an item appears in no log line, metric label or error body | Fails the job |
| Changed units' tests (same job) | U2 `LIMITS`, U4 `search-terms` task and `ask` pool, U6 `createDraft` and `discardDraft` keep their tests, with the additions tested on top | Fails the job |
| OpenAPI (existing breaking-change check, CI only) | `api/openapi/v1.yaml` gains the query, conversation, life-summary and `/settings/ask` routes and the `conversation-full` problem code; all additive | Fails on a breaking change |
| Load tests | Run by hand against the reference host before release, with U4's stub provider at the latencies in `../nfr-requirements/performance-requirements.md`; not in CI | Release checklist |
| Secrets | None: tests use U4's stub provider, so no model key is in CI | — |

## Deployment

Rolling restart of `api` as today; the migration runs first. A deployment counts as done when the existing health check on the live copy passes.

## Sources
- `../nfr-design/logical-components.md`, `../nfr-design/security-design.md`, `../nfr-design/reliability-design.md`, `../nfr-requirements/tech-stack-decisions.md`.
