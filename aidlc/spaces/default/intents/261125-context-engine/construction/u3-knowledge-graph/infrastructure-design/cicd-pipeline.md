# CI/CD Pipeline — U3 knowledge graph

U3 uses the pipeline U1 and U2 set up (`.github/workflows/ci.yml`, `deploy.yml`, `release.yml`, `uptime.yml`). This file lists what U3 adds. Answer: `infrastructure-design-questions.md` Q1 (load tests only where a change can affect them).

## Stage to gate

| Stage | What U3 adds | Gate |
|---|---|---|
| Lint and type check | `KnowledgeGraphWriter` importable only from U6's module (C7 boundary rule) | Failure blocks |
| Unit and integration tests | U3's tests, tests first, 80% line floor | Failure blocks |
| Isolation harness | One isolation test per new route and for the `user.deactivated` handler (U2's harness) | Missing test blocks |
| Load test (conditional, Q1) | A job `load-u3` in `ci.yml` that runs only when the pull request changes a path listed in `test/load/u3-paths.txt` (the knowledge-graph module, U3's migrations, the item and graph routes, the load test itself). It starts an ephemeral Compose stack in the job, seeds one organisation (10,000 items, 50,000 versions, 30,000 links, contexts 10 deep), and checks every target in `../nfr-requirements/performance-requirements.md` (search 1 s, item read 300 ms, depth-2 neighbours 100 ms, approvers 50 ms, apply 500 ms, map first page 2 s, whole map 5 s) | A missed target blocks the merge; a pull request touching none of the paths skips the job |
| Migrate and deploy | No change: U3's migrations are additive and run by `migrate` before `api` starts | As in U1 and U2 |

## Path filter

The job's condition is computed by a first step that compares the pull request's changed files with the patterns in `test/load/u3-paths.txt` (one glob per line). Keeping the list in a file lets later units add their own load tests and paths without editing the workflow logic.

## Rollback

Redeploy the previous image tag; U3's migrations only add tables, columns and indexes, so the previous image still runs.

## Secrets

None added; the load-test stack uses generated test passwords inside the job.

## Sources
- `../../u2-identity-admin/infrastructure-design/cicd-pipeline.md`, `.github/workflows/`.
- `../nfr-requirements/performance-requirements.md`, `../nfr-design/security-design.md`.
- `infrastructure-design-questions.md` Q1 and summary.
