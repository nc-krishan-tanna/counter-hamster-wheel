# CI/CD Pipeline — U5 impact assessment

U5 changes nothing in the pipeline's shape: no new job, image, container, volume, port, secret or outbound connection (NFR12.1). The existing pipeline is U1's and U2's (`.github/workflows/ci.yml`, `deploy.yml`, `release.yml`), with U4's additions; this file lists only what U5 adds. The confirmed summary is in `infrastructure-design-questions.md`.

## Database

| Where | What U5 adds |
|---|---|
| `db/src/migrations/` | One migration creating `risk_settings` (one row per organisation), its row-level security policy on `organisation_id`, and `ce_api` grants `SELECT, INSERT, UPDATE`; no grant to `ce_worker` |
| Deploy | Runs through the existing `migrate` step and its preflight; nothing new |
| Rollback | Redeploy the previous image tag; the older code never reads `risk_settings`, so the table can stay. Defaults apply whenever an organisation has no row |

## Tests in CI

| Stage | U5 adds | Gate |
|---|---|---|
| Unit and integration (existing test job, real PostgreSQL) | Blast radius, candidate building, risk rules with default and custom settings, unavailable and invalid-output results, deadlines, limits, risk-settings save with its audit entry | Fails the job; part of the 80% line coverage |
| Hidden-instruction suite (same job) | Items with hidden instructions run against U4's stub provider scripted to obey them; the dropped-entry rule and fixed rules still hold, and a seeded contradiction is found in honest mode | Fails the job |
| Isolation check (same job) | `POST /assessments`, `GET`/`PUT /settings/risk` added to the route list; organisation B never reads A's settings or sees A's items in an assessment | Fails the job, as for every route |
| Secrets | None: U5 uses U4's stub provider, so no model key is in CI | — |

## Observability

`assessment_duration_seconds{subject, status}` and `assessment_contradictions_dropped_total` appear on `api`'s existing metrics endpoint; no dashboard, alert or scrape change in U5.

## Sources
- `infrastructure-design-questions.md` (confirmed summary).
- `../nfr-design/logical-components.md`, `../nfr-design/security-design.md`.
- `../functional-design/functional-spec.md`.
