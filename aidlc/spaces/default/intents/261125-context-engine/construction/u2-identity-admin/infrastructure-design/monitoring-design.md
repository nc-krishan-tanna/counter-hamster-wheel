# Monitoring Design — U2 identity, admin and organisations

How U2's observability design (`../nfr-design/observability-design.md`) runs on U1's monitoring: prom-client on `api` and `worker` `/metrics`, pino logs to stdout collected by Docker's log rotation on the VM, the deploy health check and the uptime check in GitHub Actions. No new monitoring service.

## Metrics & KPIs

| Metric | Source | Threshold | Why it matters |
|---|---|---|---|
| `ce_signin_total{method,outcome}` | `api` | refused + locked above 20% for 10 min | Credential stuffing or a broken provider |
| `ce_rate_limited_total{limit}` | `api` | trend only | Shows limits biting real users |
| `ce_access_check_seconds` | `api` | p95 above 4 ms for 15 min | Warns before the 5 ms target (NFR2.1) |
| `ce_password_signin_seconds` | `api` | p95 above 800 ms for 15 min | Warns before the 1 s target (NFR2.2) |
| `ce_email_jobs_total{kind,result}` | `worker` | any `dead_lettered` | Invitations or resets not arriving (NFR10.2) |
| `ce_suspended_refusals_total` | `api` | trend only | Suspended organisations still trying |
| `ce_support_sessions_opened_total`, `ce_support_reads_total` | `api` | any increase (information) | Operator access is visible |
| `ce_organisation_status_changes_total{to_status}` | `api` | any increase (information) | Suspensions are deliberate |

## Alerts

| Alert | Condition | Severity | Routes to |
|---|---|---|---|
| Sign-in failures high | as above | P2 | Tech leads' channel; runbook: check provider status, then rate-limit counters |
| Access check slow | as above | P2 | Tech leads' channel; runbook: check database load and the principal query plan |
| Email dead letter | any increase | P2 | Tech leads' channel; runbook: check the provider dashboard and key, retry from the Admin dead-letter view |
| Support session opened | any increase | P3 (information) | Operators' channel |
| Deploy health check failed | password sign-in to the test organisation fails after deploy | P1 | Fails the deploy job; rollback per `cicd-pipeline.md` |

**How alerts are evaluated.** Nothing scrapes `/metrics` from outside today: Caddy never routes it, and `uptime.yml` probes only `/healthz` and MCP every 15 minutes. So U2 adds two things.
- `api` keeps each alert's rolling window from its own prom-client registry (a 1-minute sampler holding the last 15 minutes) and serves the result at `/alerts` on the private network only, like `/metrics`: one line per alert, `firing` or `ok`, with the value. Counters reset on restart, so a window starts empty after a deploy. `shortcut: windows live in one api's memory; with a second api copy (U20) move evaluation to a Prometheus scraper.`
- `uptime.yml`, every 15 minutes, adds a step that runs `ssh deploy@<host> "cd /opt/context-engine && docker compose exec -T api wget -qO- http://localhost:<port>/alerts"` with the existing deploy SSH key and host key secrets, and fails the job when any P1 or P2 alert is `firing`. GitHub's failed-workflow notification is the page to the tech leads. P3 alerts are printed in the job log and never fail it.

Thresholds sit below every target so there is time to act.

## SLIs / SLOs

| SLI | SLO target | Measurement window |
|---|---|---|
| Password sign-in success for correct credentials: `uptime.yml` adds a password sign-in as the seeded test owner of organisation A every 15 minutes (existing `SEED_E2E_A_OWNER_PASSWORD` secret), and the deploy check does the same after each deploy; the success ratio is read from the workflow run history | 99.5% | 30 days rolling |
| Access check p95 | at most 5 ms | 30 days rolling |
| Email handed to provider within 1 minute | 95% | 30 days rolling |

## Logs & Tracing

Logs: one JSON line per request and per refusal (request id, organisation id, principal id, route, problem code), never emails, names, tokens or reasons (NFR6.1); Docker's `json-file` driver with rotation (U1). Request ids come from Caddy and are returned in responses. Tracing stays deferred, as in U1. Dashboard: none new; the metrics above are read through the existing `/metrics` scrape until U20 adds dashboards.

## Sources
- `../nfr-design/observability-design.md`, `../nfr-design/performance-design.md`, `../nfr-design/reliability-design.md`.
- `../../u1-walking-skeleton/infrastructure-design/infrastructure-specification.md` (logging and uptime setup).
