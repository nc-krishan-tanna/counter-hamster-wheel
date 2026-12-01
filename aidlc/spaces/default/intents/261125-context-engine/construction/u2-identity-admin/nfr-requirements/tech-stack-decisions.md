# Tech Stack Decisions — U2 identity, admin and organisations

U2 keeps the stack U1 fixed (`../../u1-walking-skeleton/nfr-requirements/tech-stack-decisions.md`: Node.js, Fastify, Kysely, PostgreSQL with row-level security, pg-boss, Better Auth, Caddy, Vitest). It adds only what sign-in, email and operators need, following the project rule to use established, proven libraries (`project.md`, Corrections). Answers are `Q<n>` in `nfr-requirements-questions.md`. Exact versions are pinned at code generation.

## Choices

| Area | Choice | Why | Alternatives rejected | Source |
|---|---|---|---|---|
| Accounts across organisations | Keep Better Auth's single user table with one unique email; an email has an account in one organisation only | The requirement changed to one organisation per email (FR14.2, Q3), so no customisation of the library is needed | Per-organisation Better Auth accounts; an internal sign-in name; a separate identity service such as Keycloak (Q1 options, no longer needed) | Q1, Q3 |
| Single sign-on | Better Auth's built-in Google and Microsoft providers | Same library as password sign-in; sessions in our PostgreSQL | Auth.js or a second library: two session systems | U1 choice, summary |
| Operator sign-in | A second Better Auth setup with its own tables and cookie, plus its two-factor plugin (authenticator-app codes) | Operators stay outside every organisation's tables and sessions | Same tables with an "operator" flag: mixes operators into organisation lookups | design Q6, summary |
| Email | One mail provider's HTTP API behind a small `Mailer` interface, sent from a job queue job | Answer Q2; the interface keeps the provider swappable (NFR12) | SMTP; SMTP with a copyable-link fallback | Q2 |
| Mail provider | Picked at code generation (for example Postmark or Resend); key from the secret store | Both have Node clients and sending APIs | — | summary |
| Rate limits and lockout | Better Auth's rate limiter with database storage | Shared by every `api` copy (NFR4.1); no extra store such as Redis | In-memory limiter: breaks with two copies; Redis: one more container | summary |
| Contrast check | WCAG 2.1 relative-luminance formula as a small, tested function | One formula, no dependency needed | A colour library: a dependency for a few lines | design BR5.5 |

## Requirements carried here

| ID | Requirement | Pass/fail check |
|---|---|---|
| NFR11.1 | U2's code is written tests first, with at least 80% line coverage, and its CI jobs block the merge on failure (team practice) | Vitest coverage report; CI status |
| NFR12.1 | No U2 dependency ties the product to one cloud provider: the mail provider sits behind the `Mailer` interface, and Google and Microsoft are optional sign-in methods | Code review; a test runs the whole suite with a stub `Mailer` and no single sign-on configured |
| NFR15.1 | On the hosted service the organisation's hosting region is read from install configuration and shown in settings; a self-hosted install shows none (BR6.10). Backups in the same region are designed in Infrastructure Design | Test: `GET /organisation` returns the configured region in hosted mode and none in self-hosted mode |

## Sources
- `../../u1-walking-skeleton/nfr-requirements/tech-stack-decisions.md`.
- `inception/requirements-analysis/requirements.md` (FR14.2 as changed on 2026-11-30, NFR11, NFR12, NFR15).
- `../functional-design/rules.md` (BR5.5, BR6.10, BR7.8).
- `nfr-requirements-questions.md` Q1 to Q3 and summary.
