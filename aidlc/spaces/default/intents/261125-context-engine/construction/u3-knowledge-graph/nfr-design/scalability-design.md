# Scalability Design — U3 knowledge graph

How U3 meets `../nfr-requirements/scalability-requirements.md`.

| Requirement | Design |
|---|---|
| NFR4.1 10,000 items, 50,000 versions, 30,000 links | Every index starts with `organisation_id`; search uses one GIN index over current versions only (old versions are not indexed); map pages are bounded at 2,000 items |
| NFR4.2 No per-request state | U3 keeps nothing in `api` memory; the map's consistent read uses a time in the cursor, not a server-side session, so any `api` copy can serve any page |
| NFR4.3 Organisation-first keys | Composite primary and foreign keys `(organisation_id, ...)` on every U3 table, as in U1 |

## Sources
- `../nfr-requirements/scalability-requirements.md`, `performance-design.md`.
