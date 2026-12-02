# Logical Components — U5 impact assessment

Where U5's parts sit and what each can break. U5 adds no container (NFR12.1).

| Component | Runs in | Responsibility | Failure domain and blast radius |
|---|---|---|---|
| `impact-assessment` module (`api/src/impact-assessment/`) | `api` | C7 `assess`: blast radius, candidates, contradiction call, risk rules | A bug or outage gives the unavailable result; proposals are still saved and approvals keep working (NFR10.1) |
| Routes | `api` (public addresses) | `POST /assessments` (Contributor+), `GET`/`PUT /settings/risk` (Admin) | Only the organisation's own settings and items |
| `risk_settings` table | PostgreSQL (existing database) | One row per organisation; defaults when absent | Row-level security; a bad row only changes that organisation's risk levels, never hides a contradiction (BR3.4) |
| U3 `KnowledgeGraphReader` | `api`, in process | `getItems`, `neighbours`, `search` | Its errors give the unavailable result |
| U4 `AIGateway` | `api`, in process | `complete` with task `contradiction` | `unavailable` or `invalid-output` gives the unavailable result |
| U6 `proposal.reassess` job | `worker`, through U6 | Background retry of unavailable proposal assessments | Owned by U6; uses U5 only through `assess` |

## Dependencies

U5 depends on U2 (Access, rate counter, audit log), U3 (reader) and U4 (gateway). U6, U14, U17 and U19 depend on U5. U5 depends on none of them.

## Shared resources

- U4's per-organisation call limit (4 at a time per `api` copy) is shared with other AI features; an assessment waits for a slot within its 40-second deadline.
- U2's `rate_limit_counters` gains the `assessment_preview` rule.
- The existing metrics endpoint gains `assessment_duration_seconds{subject, status}` and `assessment_contradictions_dropped_total`, without an organisation label.

## Sources
- `../nfr-requirements/tech-stack-decisions.md`, `../nfr-requirements/security-requirements.md`.
- `../functional-design/functional-spec.md`.
- `security-design.md`.
