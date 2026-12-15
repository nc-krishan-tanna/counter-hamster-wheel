# Monitoring Design: U19 u19-web-change-admin

U19 adds no metric source and no alert. What it relies on:

| What | Where it is measured | Alert |
|---|---|---|
| New routes' request count, errors and duration | The api's existing request metrics, labelled by route (NFR13.1) | The existing api error-rate alert covers them |
| Failed background jobs | `dead_letter_count` per job type in `worker/src/metrics.ts` (NFR13.2) | Existing dead-letter alert; the Settings › Background jobs tab is where an Admin acts on it |
| Web container health | Caddy's `/healthz` answered before the page fallback (NFR13.4) | Existing uptime check (`.github/workflows/uptime.yml`) |
| Rate-limit refusals for `signupCheckIp` and `logoUpload` | The api's existing `429` counts by limit name | None new; visible on the dashboard beside the other limits |
| A person's error report | The request id shown on screen (NFR13.3), matched to the api's structured log line | — |

The web app sends no telemetry from the browser (NFR6.2).

## Sources

- `construction/u19-web-change-admin/nfr-design/logical-components.md`, `security-design.md`.
- `construction/u19-web-change-admin/functional-design/functional-spec.md`.
- `inception/domain-design/components.md`, `inception/contract-design/contract-summary.md`.
