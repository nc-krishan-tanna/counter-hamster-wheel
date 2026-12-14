# Infrastructure Specification — U14 knowledge query

U14 adds no deployable. It is the module `api/src/query/` inside the `api` container, on the database, queue and AI gateway the earlier Units already run (`../nfr-design/logical-components.md`). No questions were needed: every choice follows `../nfr-design/`.

## Deployment

| Facet | Choice | Rationale |
|---|---|---|
| Compute model | The existing `api` container; a second `api` copy may run beside it | NFR4.1: no state in the process apart from U4's per-copy AI slots |
| Expiry job | A daily timer in `api` (the pattern of `api/src/freshness/start-timer.ts`) enqueues `conversation.expire` per active organisation with singleton key `conversation.expire:<organisation>:<date>`; an `api` runner runs it | NFR10.4; same as the freshness daily check; no `ce_worker` grant |
| Networking | No new port or outbound connection; routes join the existing `/v1` prefix; model calls go through U4's gateway | NFR12.1 |
| Storage | Four new tables (`conversations`, `conversation_messages`, `life_summaries`, `ask_settings`) in the existing PostgreSQL database with row-level security | `../nfr-design/security-design.md` Tenancy and history |
| Environments | dev, CI and the live copy as today; the migration runs at start-up through the existing `migrate` step | No new environment |
| IaC | The Compose file and workflows are unchanged | No new service or setting |
| Sizing | Within the reference host of NFR4: 10,000 items, 2,000 live conversations, 60 answers a minute per organisation | `../nfr-requirements/scalability-requirements.md` |

## Infrastructure Services

| Service | Role | Configuration | Notes |
|---|---|---|---|
| PostgreSQL | database | Four tables; indexes `conversations (organisation_id, owner_user_id, last_message_at)`, `conversation_messages (conversation_id, created_at)`, primary key `life_summaries (item_id)`; grants on the four tables only for the `api` role | Reads U3's existing GIN search index; adds none |
| pg-boss queue (in PostgreSQL) | queue | `conversation.expire` added to `JOB_TYPES` and `QUEUE_OPTIONS` (default expiry and retries) | Dead letters in `conversation.expire.dead` |
| `rate_limit_counters` | rate limits | New `LIMITS.askAnswer`: 60 per 60 s per organisation | Shared by all `api` copies |
| U4 AI gateway | model access | New task `search-terms` (light tier); `pool: 'ask'` option backed by a second slot pool of 6 per organisation per copy | Uses each organisation's configured provider; no new key |

## Shared Infrastructure

| Shared Resource | Owner Unit | Consumer Units | Access Boundary |
|---|---|---|---|
| Knowledge graph reader and search index | U3 | U14 | In process, read only, through `KnowledgeGraphReader` |
| AI gateway and its slot pools | U4 | U5, U6, U9, U14, U17 | `complete` only; U14 alone uses the `ask` pool |
| Drafts | U6 | U14 | `createDraft` and `discardDraft` on U6's C7 interface |
| Job queue and runner | U8 | U14 | Existing `createRunner`; one new job type |
| Rate-limit counters | U2 | U14 | One new `LIMITS` entry |

## Sources
- `../nfr-design/*.md`, `../nfr-requirements/tech-stack-decisions.md`, `../functional-design/functional-spec.md`, `inception/contract-design/contract-summary.md`.
- `inception/domain-design/components.md` (KnowledgeQuery runs in `api` beside KnowledgeGraph, AccessControl, AIGateway and ProposalWorkflow).
