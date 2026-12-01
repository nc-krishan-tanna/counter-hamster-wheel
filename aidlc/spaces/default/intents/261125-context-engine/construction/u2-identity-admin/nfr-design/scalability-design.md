# Scalability Design — U2 identity, admin and organisations

How U2 meets `../nfr-requirements/scalability-requirements.md`.

| Requirement | Design |
|---|---|
| NFR4.1 Shared state across `api` copies | Sessions (Better Auth's tables), rate-limit and lockout counters (`rate_limit_counters`, `security-design.md`), invitations and every U2 table live in PostgreSQL; `api` holds no per-user memory. A second `api` copy behind Caddy needs no configuration change |
| NFR4.2 1,000 people per organisation, 100 organisations | Every U2 table is keyed and indexed by `organisation_id` first, so per-organisation queries stay small as organisations are added; no query scans across organisations except Tenancy's system lookups, which use unique indexes (`user.email`, `chat_workspace_links(platform, external_workspace_id)`) |
| NFR4.3 Scheduled work per organisation | The scheduler calls `Access.activeOrganisations()` and enqueues one job per active organisation with a singleton key `<job type>:<organisationId>:<run date>`, so a repeated scheduler run adds nothing |

Capacity beyond these sizes is the hosted service's open question (requirements A8); nothing in U2 needs to change to raise it except database sizing (Infrastructure Design).

## Sources
- `../nfr-requirements/scalability-requirements.md` (NFR4.1 to NFR4.3).
- `../functional-design/rules.md` (BR6.7).
