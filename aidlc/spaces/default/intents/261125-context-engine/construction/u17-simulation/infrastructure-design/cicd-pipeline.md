# CI/CD Pipeline — U17 simulation

U17 changes nothing in the pipeline's shape: no new job, image, container, volume, port, secret or outbound connection (NFR12.1). The existing pipeline is U1's and U2's (`.github/workflows/ci.yml`, `deploy.yml`, `release.yml`), with the additions of later Units; this file lists only what U17 adds. No questions were needed: every point follows the NFR design in `../nfr-design/`.

## Database

| Where | What U17 adds |
|---|---|
| `db/src/migrations/` | One migration creating `sandbox_sessions` and `scenario_runs`, each with `organisation_id`, a row-level security policy on it, an index on `expires_at`, and `ce_api` grants `SELECT, INSERT, UPDATE, DELETE`; no grant to `ce_worker` |
| Deploy | Runs through the existing `migrate` step and its preflight; nothing new |
| Rollback | Redeploy the previous image tag; the older code never reads the two tables, so they can stay. Sandboxes already in them expire and are removed by the next release that has the sweep, and no real knowledge refers to them |

## Tests in CI

| Stage | U17 adds | Gate |
|---|---|---|
| Unit and integration (existing test job, real PostgreSQL) | Sandbox creation with its assessment, the creator-only and expiry reads, scenario set building with sandbox text swapped in, citation filtering, the unavailable and timeout results, limits, and conversion into proposals with rollback and the repeat lookup. Written tests first | Fails the job; part of the 80% line coverage |
| Proposal path regression (same job) | The proposal path split into a part that runs inside a caller's transaction, with an optional create id and hash: every existing proposal test passes unchanged | Fails the job |
| Hidden-instruction suite (same job) | Items and prompts with hidden instructions run against U4's stub provider scripted to obey them; no unsent item is cited and a real citation is kept | Fails the job |
| Isolation check (same job) | `POST /sandboxes`, `POST /sandboxes/{sandboxId}/scenarios` and `POST /sandboxes/{sandboxId}/draft` added to the route list; organisation B never opens, runs or converts A's sandbox | Fails the job, as for every route |
| Secrets | None: U17 uses U4's stub provider, so no model key is in CI | — |

## Observability

`ce_sandbox_created_total`, `ce_scenario_duration_seconds{status}` and `ce_scenario_citations_dropped_total` appear on `api`'s existing metrics endpoint; no dashboard, alert or scrape change in U17. The expiry timer starts from `api`'s `main.ts` and needs no new setting.

## Sources
- `../nfr-design/logical-components.md`, `../nfr-design/security-design.md`.
- `../nfr-requirements/tech-stack-decisions.md`.
- `../functional-design/functional-spec.md`.
- `inception/domain-design/components.md` (the Simulation building block: embedded in `api`, no deployable of its own).
