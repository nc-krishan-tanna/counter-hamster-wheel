# NFR Requirements Questions — U2 identity, admin and organisations

U2 builds on the stack U1 fixed (`../../u1-walking-skeleton/nfr-requirements/tech-stack-decisions.md`: Node.js, Fastify, Kysely, PostgreSQL with row-level security, pg-boss, Better Auth, Caddy). Most of U2's targets follow from that and from the requirements; only two choices are open. What I will assume for the rest is listed in the summary at the end.

## Q1. [Tech lead] How should one email hold separate accounts in several organisations?

U2's design says the same email may have a separate account, password and role in each organisation (BR1.6, requirement FR14.2). U1 found that Better Auth keeps one user table with a unique email, so today one email can only belong to one organisation.

A. Keep Better Auth and make its accounts per organisation: its user table gets the organisation and a unique (organisation, email) pair, and every sign-in, reset and verification lookup is limited to the organisation of the address it arrived at. Needs a tested customisation of how the library finds a user.
B. Keep Better Auth and give each account an internal sign-in name made of the organisation and the email; the real email is kept in our own column for display and mail. No library customisation, but the library's own emails and lookups must always use the internal name.
C. Run a separate identity service (for example Keycloak, one realm per organisation). Accounts are separate by design, but it adds a container to every install and reverses U1's choice.
X. Other (please specify)

[Answer]: X. Other: superseded by Q3. One account belongs to one organisation and only ever sees that organisation's context; with one organisation per email (Q3), Better Auth's single unique email is kept as it is.

## Q2. [Tech lead] How does the product send email (invitations, email verification, password reset)?

Invitation-only joining (U2 design, Q1) and password sign-in both need email. Nothing sends email yet.

A. Plain SMTP, configured through environment variables. Works with any mail provider, including a self-hosted one.
B. One provider's HTTP API (for example Postmark or Resend). Simpler to set up for the hosted service, but self-hosted installs must use that provider.
C. SMTP as in A, and when no SMTP is configured, the Admin sees a copyable invitation link instead of an email being sent. Password reset then needs an Admin.
X. Other (please specify)

[Answer]: B

## Q3. [Product owner] Follow-up to Q1: may the same email address have its own, separate account in a second organisation?

Your answer to Q1 holds and is not changing: an account belongs to one organisation and only ever sees that organisation's knowledge. Q1 was about something narrower. The requirements (FR14.2) and the story "Sign in to my organisation" (US7.3, AC7.3.1) say a consultant like Theo, who works for two client organisations, can have a second account in the other organisation with the same email. The two accounts are fully separate, with their own password, role and sessions, and neither can see the other organisation.

A. Yes, keep FR14.2. The same email can have separate accounts in different organisations, and each account only ever sees its own organisation. Q1's options then decide how to build that.
B. No. An email can have an account in only one organisation on the whole service. FR14.2 and AC7.3.1 change, and an invitation to an email already used in another organisation is refused, without saying where it is used.
X. Other (please specify)

[Answer]: B. One organisation per email. Third parties such as consultants are invited with a distinct address, for example name+hostorg@domain, so mail still reaches the same inbox but the sign-in library sees different emails.

## Consolidated Summary Confirmation

Your answers:
- Accounts (Q1, Q3): an account belongs to one organisation and only ever sees that organisation. An email has an account in at most one organisation on the whole service; third parties are invited with a distinct address per organisation (for example name+hostorg@domain). Better Auth's single unique email is kept as it is. Requirement FR14.2, story AC7.3.1 and U2's design (BR1.6) are updated to match.
- Email (Q2): sent through one mail provider's HTTP API, for the hosted service and self-hosted installs alike.

What I will assume unless you say otherwise:
- The mail provider is picked at code generation (for example Postmark or Resend); its API key comes from the secret store. Emails are sent through the job queue, so a provider outage delays them but never blocks an invitation; 3 attempts, then a dead letter.
- Emails are compared ignoring letter case, and a "+tag" is never stripped. Google and Microsoft return a person's main address, so someone invited with a "+tag" address signs in with email and password.
- Google and Microsoft sign-in use Better Auth's built-in providers; Microsoft accepts any work tenant, because only invited emails get in.
- Operators sign in through a separate Better Auth setup with its own tables and cookie, at the operator address only, with its two-factor plugin (authenticator-app codes).
- Sessions last 7 days and are refreshed daily; operator sessions last 8 hours with no refresh.
- Rate limits: sign-up 5 per IP address per hour; invitations 100 per organisation per day; password reset 3 per account per hour.
- Speed: the per-request organisation, identity and role check adds at most 5 ms at p95; password sign-in completes within 1 second at p95, not counting Google or Microsoft.
- Logs, metrics and errors never contain an email address or a name, only ids.
- Password sign-in keeps working when Google or Microsoft is down.
- Cross-organisation checks (an email used elsewhere, a chat workspace linked elsewhere) run only inside Tenancy under the system role.
- Backups in the same region as the hosted data are left to Infrastructure Design.

Does this all look correct before I generate the artifact?

- Looks correct
- Request changes

[Answer]: Looks correct
