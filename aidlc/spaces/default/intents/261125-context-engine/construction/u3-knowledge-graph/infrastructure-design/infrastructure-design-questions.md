# Infrastructure Design Questions — U3 knowledge graph

U3 adds no container, service, secret or setting: it is a module in `api` on the hosts U1 designed (`../nfr-design/logical-components.md`). Its database growth (a few hundred megabytes per organisation at 10,000 items, with indexes) fits U1's Supabase Pro plan and self-hosted volume. One choice is open.

## Q1. [Tech lead] Where should U3's load tests at 10,000 items run?

U3's speed targets (search 1 s, map first page 2 s and whole map 5 s, apply 500 ms, at 10,000 items) need a seeded database and a few minutes of load to check. Seeding and running them takes roughly 5 to 10 minutes of CI time.

A. A scheduled nightly GitHub Actions workflow against an ephemeral Compose stack, failing the run (and alerting the tech leads) when a target is missed; pull requests run only the normal tests. About 5 to 10 CI minutes a night.
B. On every pull request, blocking the merge when a target is missed. About 5 to 10 extra CI minutes per pull request, and slower merges.
C. Only at Build and Test and before a release, run by hand.
X. Other (please specify)

[Answer]: X. Other: Testing should be focused only on areas where changes are made/will impact. We can therefore run on every PR where required but not where not required

## Consolidated Summary Confirmation

Your answer:
- Load tests (Q1): run on a pull request only when it changes something that can affect the knowledge graph's speed, and then block the merge if a target is missed. The CI workflow decides from the changed paths: `api/src/knowledge-graph/**`, U3's database migrations (`db/src/migrations/` files for U3 tables, indexes or search), `api/src/routes/` files serving items or the graph, and the load-test files themselves. A pull request that touches none of these skips the load tests and costs no extra CI minutes.

What I will assume unless you say otherwise:
- The path list lives in one place (the workflow's path filter, generated from a file `test/load/u3-paths.txt`), so later units add their own load tests and paths the same way.
- The load test seeds one organisation at the agreed size (10,000 items, 50,000 versions, 30,000 links, contexts 10 deep) in an ephemeral Compose stack inside the CI job, then checks every speed target, including the map's first page (2 s) and whole map (5 s).
- No new container, host, secret or setting; U3's metrics and alerts use the existing `/metrics` and U2's `/alerts`.
- Deploy is unchanged: U3's migrations are additive, run by `migrate`, and the previous image still works against them for rollback.

Does this all look correct before I generate the artifact?

- Looks correct
- Request changes

[Answer]: Looks correct
