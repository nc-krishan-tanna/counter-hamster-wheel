# Observability Design — U2 identity, admin and organisations

How U2 meets `../nfr-requirements/observability-requirements.md`, using U1's prom-client registry on `/metrics` and pino logs (contract C8 in `inception/contract-design/contract-summary.md`). Labels never hold an email, name or free text.

## Metrics

| Metric | Type | Labels | Requirement |
|---|---|---|---|
| `ce_signin_total` | counter | `method` (password, google, microsoft, operator), `outcome` (ok, refused, locked, provider_unavailable) | NFR13.1 |
| `ce_rate_limited_total` | counter | `limit` (password_account, password_ip, totp, signup, invitation, reset) | NFR13.1 |
| `ce_suspended_refusals_total` | counter | `organisation_id` | NFR13.1 |
| `ce_access_check_seconds` | histogram | none | NFR13.2, NFR2.1 |
| `ce_password_signin_seconds` | histogram | `outcome` | NFR13.2, NFR2.2 |
| `ce_email_jobs_total` | counter | `kind`, `result` (sent, retried, dead_lettered) | NFR13.3 |
| `ce_support_sessions_opened_total`, `ce_support_reads_total` | counter | `organisation_id` | NFR13.4 |
| `ce_organisation_status_changes_total` | counter | `to_status` | NFR13.4 |

## Alerts

Thresholds sit below anything that would breach the targets, so there is time to act.

| Alert | Condition | Why |
|---|---|---|
| Sign-in failures high | refused or locked above 20% of `ce_signin_total` for 10 minutes | Credential stuffing, or a broken provider |
| Access check slow | `ce_access_check_seconds` p95 above 4 ms for 15 minutes | Warns before NFR2.1's 5 ms |
| Email dead letter | any `ce_email_jobs_total{result="dead_lettered"}` increase | Invitations not arriving (existing C3 dead-letter alert) |
| Support session opened | any increase, information only | Visibility of operator access |

## Logs

Each refusal logs one line: request id, organisation id, principal id when known, route, problem code (NFR13.5). The request id is taken from Caddy's request header, or generated, and returned in the response so a person's report can be matched to a log line. Tracing stays deferred, as in U1.

## Sources
- `../nfr-requirements/observability-requirements.md` (NFR13.1 to NFR13.5), `../nfr-requirements/performance-requirements.md`.
- `security-design.md` (limits and refusal codes).
