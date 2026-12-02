# Logical Components — U4 AI gateway

Where U4's parts sit, what each can break, and what they share. U4 adds no container (NFR12.1).

| Component | Runs in | Responsibility | Failure domain and blast radius |
|---|---|---|---|
| `ai-gateway` module (`api/src/ai-gateway/`) | `api` | C5 `complete` and `testConnection`; settings service; key sealing; guarded fetch; limits; metrics | A bug here makes AI features return `unavailable`; approvals, browsing and answering from approved knowledge keep working (NFR10.1). It cannot read another organisation's rows (row-level security) |
| Settings routes | `api` (public addresses) | `GET`, `PUT`, `DELETE /settings/ai-model`, `POST /settings/ai-model/test` for Admins | Only the organisation's own AI settings |
| Internal model route | `api` (internal address only) | `POST /internal/ai/complete` for the worker | Only reachable from the private network with the worker credential |
| Worker gateway client (`worker/src/ai-gateway-client.ts`) | `worker` | Same C5 signature, forwards to the internal route, waits up to 35 s | If `api` is down, jobs defer (`unavailable/connection`); no job is lost |
| `ai_model_configs`, `ai_provider_credentials` | PostgreSQL (existing database) | Settings and sealed keys, row-level security, `ce_api` grants only | Encrypted keys only; a database copy without the environment keys reveals no provider key |
| `AI_KEY_ENCRYPTION_KEYS` | Environment of `api` and `migrate` (secret store) | Seals and opens provider keys | Required at start (Q1); losing it means Admins re-enter keys, nothing else |
| Reseal command (`db/src/reseal-ai-keys.ts`) | One-off, `migrate` image, owner role | Key rotation (W6) | Safe to re-run; prints keys per version |
| AI provider or self-run endpoint | Outside our network (or the self-hoster's network) | The model | Organisation-chosen; its outage affects only that organisation's AI features |

## Shared resources

- The `api` process: model calls hold a connection for up to 30 s; the per-organisation limit of 4 calls per copy keeps one organisation from taking them all (NFR5.7).
- `rate_limit_counters` (U2's table) gains the `ai_model_test` rule.
- The existing metrics endpoint and log stream.

## What Infrastructure Design needs from U4

- One new required secret, `AI_KEY_ENCRYPTION_KEYS`, in every Compose file, `.env.example`, the hosted deploy and CI.
- Outbound HTTPS from `api` to the providers' addresses; no inbound change.
- No new container, volume or port.

## Sources
- `security-design.md`, `nfr-design-questions.md` Q1 and Q2.
- `../nfr-requirements/tech-stack-decisions.md`, `../functional-design/functional-spec.md`.
- `inception/contract-design/contract-summary.md` (C1, C3, C5, C7).
