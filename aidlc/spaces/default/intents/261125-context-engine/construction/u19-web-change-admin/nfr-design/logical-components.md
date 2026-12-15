# Logical Components: U19 u19-web-change-admin

Where U19's NFR patterns live. No new service or container: U19 changes the web app, adds routes inside the existing `api`, and changes the Caddy configuration.

| Component | Lives in | What U19 adds | NFR patterns applied | Failure domain and blast radius |
|---|---|---|---|---|
| Web app (organisation address) | `web` container, static files behind Caddy | Shell, S4, S5, S9, S11, S12, sign-in, S14 to S17, path routing | CSP, no device storage, back-off on 429, session-ended banner, axe checks | A broken build affects only the screens; the API, MCP and chat keep working |
| Operator console (operator address) | Same web build, served at the operator address | S18 | Same CSP through the shared header snippet; calls only the operator API | Operator console only |
| Caddy (edge) | `web` container | Shared `(security-headers)` snippet; `try_files` page fallback after the API handles, on both site blocks | Headers on every answer; API paths never fall back to the page | A configuration error affects every address: covered by the deploy header test |
| API: U19 routes | `api` container, existing request pipeline | CC1 to CC14 and the logo route | Route-class role checks, schema validation, row-level security, rate limit `signupCheckIp`, Admin activity records | One route's failure is that route's error answer; nothing shared is held |
| Logo storage | Object store and `organisation_logos` table | Logo files and their rows | Type sniffing, SVG cleaning, organisation-scoped keys, sandboxed serving | One organisation's logo |
| Job queue (existing) | Database, worker | Nothing new; read and act through CC1 to CC3 | Organisation-scoped dead-letter operations | Retrying a job re-runs it once, as its handler already allows |
| Migration | `db` package | `organisation_logos`; `setup_completed_at` and `setup_step` on organisation settings, backfilled for organisations with an Admin | Forward-only, one migration | Upgrade step; tested on a copy with existing organisations |

## Shared resources

- `rate_limit_counters`: gains `signup_check_ip`; shared by every api copy, as today.
- The authentication library's session store: read only, never changed by U19.
- The existing worker metrics (`dead_letter_count` per job type, in `worker/src/metrics.ts`) stay the alert source for failed jobs; the screen is only the place to act on them.

## Sources

- `construction/u19-web-change-admin/nfr-requirements/performance-requirements.md`, `security-requirements.md`, `tech-stack-decisions.md`.
- `construction/u19-web-change-admin/functional-design/functional-spec.md` (CC1 to CC14, deployment change).
- `inception/contract-design/contract-summary.md`.
