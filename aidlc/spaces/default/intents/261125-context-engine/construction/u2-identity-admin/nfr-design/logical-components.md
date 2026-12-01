# Logical Components — U2 identity, admin and organisations

Where U2's NFR patterns live, for Infrastructure Design. U2 adds no container: everything runs in `api`, except sending email, which runs in `worker` (`inception/units-generation/unit-of-work.md`, `inception/contract-design/contract-summary.md`).

| Component | Runs in | Holds | Database role | Failure domain and blast radius |
|---|---|---|---|---|
| Access (request pipeline and `Access` interface, C7) | `api` | No state; reads people, groups, organisations | `ce_api` | Down with `api`; a bug here refuses requests rather than leaking (fails closed) |
| Better Auth (organisations) | `api`, at organisation addresses | Users, sessions, accounts, API keys, rate limits | `ce_api` | Its tables are outside row-level security; protected by the same-organisation check (step 4) |
| Better Auth (operators) | `api`, at the operator address only | Operator users, sessions, second factors | `ce_api` | Separate tables, secret and cookie; hosted service only |
| Tenancy | `api` | Organisations, status changes, support sessions and log | `ce_api`, plus a 2-connection `ce_system` pool used only here | The only cross-organisation code path; lint rule keeps the system pool inside it |
| IdentityAccess admin | `api` | Invitations, groups, service accounts, chat links, Admin activity | `ce_api` | One organisation per transaction under row-level security |
| OrgSettings | `api` | Organisation settings | `ce_api` | Same |
| Mailer and `email.send` handler | `worker` | Nothing; reads addresses through the API at send time | `ce_worker` (job queue only) | A provider outage delays emails only; dead letters are visible to Admins |
| Isolation test harness | CI | — | test roles | Fails the build when a route, tool or job type lacks an isolation test |

**Shared resources:** the PostgreSQL database (every component), the Better Auth secret per instance and the mail provider key (secret store), and Caddy as the single HTTPS edge that sets the forwarded-for header.

**New configuration for Infrastructure Design:** `OPERATOR_BASE_ADDRESS`, `BETTER_AUTH_OPERATOR_SECRET`, `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, `MICROSOFT_CLIENT_ID` and `MICROSOFT_CLIENT_SECRET` (optional), `MAIL_PROVIDER_API_KEY`, `MAIL_FROM_ADDRESS`, `INSTALL_MODE` (`self-hosted` or `hosted`), `HOSTING_REGION` (hosted only), and the `ce_system` database URL.

## Sources
- `security-design.md`, `reliability-design.md`.
- `inception/units-generation/unit-of-work.md` (containers), `inception/contract-design/contract-summary.md` (C3, C7, C9).
