# Logical Components — U3 knowledge graph

U3 adds no container: it is a module in `api` (`inception/units-generation/unit-of-work.md`), with one job handler in `api` for `user.deactivated` (contract C3 in `inception/contract-design/contract-summary.md`).

| Component | Runs in | Holds | Database role | Failure domain |
|---|---|---|---|---|
| KnowledgeGraph module (`KnowledgeGraphWriter`, `KnowledgeGraphReader`, C7) | `api` | Items, versions, links, types, ownership changes, confirmations, search rows | `ce_api` | Down with `api`; writes only inside U6's decision transaction |
| Item and graph routes (`/v1/items/*`, `/v1/graph`) | `api` | Nothing | `ce_api` | Read-only; role-checked by U2's pipeline |
| `user.deactivated` handler | `api` (pg-boss consumer) | Nothing | `ce_api` | Retried by the job policy; idempotent |

**Shared resources:** the PostgreSQL database; U2's `Access` (roles, `canOwn`, approvers, settings); U7's `Notify` (in-process, in-transaction).

**For Infrastructure Design:** no new container, service, secret or setting. Database growth at 10,000 items per organisation is a few hundred megabytes including indexes.

## Sources
- `security-design.md`, `performance-design.md`, `reliability-design.md`.
- `inception/units-generation/unit-of-work.md`, `inception/contract-design/contract-summary.md`.
