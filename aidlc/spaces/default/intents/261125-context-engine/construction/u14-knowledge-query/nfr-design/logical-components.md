# Logical Components — U14 knowledge query

U14 is a module `api/src/query/` inside the `api` container. It adds no container (NFR12.1). The tests and tooling of `../nfr-requirements/tech-stack-decisions.md` apply (NFR11.1: tests first, 80% line coverage, CI).

## Components

| Component | Does | Depends on |
|---|---|---|
| `routes` | The `query`, conversation, life-summary and `/settings/ask` routes; zod validation, role checks, rate limit | U2 pipeline and `LIMITS`, the services below |
| `search` | WF1: search words, U3 search, role filter, labels | U3 `KnowledgeGraphReader`, U2 `Access`, U4 (`search-terms`, ask pool) |
| `answer` | WF2: prompt, answer call, citation check, no-match and fallbacks | `search`, U4 (`answer`, ask pool) |
| `conversation` | WF3, WF4: turns, classify, impact, draft-on-yes, turn transaction | `answer`, U5 `ImpactAssessment`, U6 `createDraft`, U4 |
| `life-summary` | WF5: history mark, rebuild, store | U3 reader (history), U4 (`summarise`) |
| `expiry` | WF6: daily per-organisation job | C3 job runner, U6 `discardDraft` |
| `settings` | WF7: Ask retention days | database |
| `deadline` | The 28 s request deadline and per-call budgets | none |
| `repo` | Kysely queries for the four U14 tables | `withOrganisation` |

## Failure domains and blast radius

| Failure | Effect | Contained by |
|---|---|---|
| AI model slow or down | Answers fall back to search results; summaries absent | Deadline and fallbacks (reliability design) |
| Ask pool full | That organisation's extra answers reply `unavailable` | Separate pool: assessments and other AI uses unaffected |
| Assessment burst | No effect on answers | Separate pool |
| Expiry job fails | Expired conversations linger in the database but read as not found | Read-time check; dead-letter alert |
| U5 down | Impact shows `contradiction-check-unavailable`; drafts still possible | U5's own result |
| Database down | U14 down with the rest of `api` | `api` readiness (C8) |

## Shared resources

- PostgreSQL: four new tables, U3's search index (read only).
- U2's `rate_limit_counters` (new key `ask_answer`).
- U4's gateway: new task `search-terms`, new `pool: 'ask'` option with 6 slots per organisation per copy.
- C3 job runner: new job `conversation.expire`.

## Changes to other units (additive)

| Unit | Change |
|---|---|
| U2 | `LIMITS.askAnswer` entry |
| U4 | `search-terms` task; `pool: 'ask'` option and a second slot pool of 6 |
| U6 | `createDraft` and `discardDraft` on its C7 interface (named in the functional spec) |

## Sources
- `../functional-design/functional-spec.md`, `../nfr-requirements/tech-stack-decisions.md`, `inception/contract-design/contract-summary.md`.
