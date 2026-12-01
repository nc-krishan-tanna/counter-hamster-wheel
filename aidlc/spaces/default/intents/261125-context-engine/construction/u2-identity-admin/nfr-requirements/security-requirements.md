# Security Requirements — U2 identity, admin and organisations

U2 owns sign-in, roles, service accounts, organisation settings and the hosted service's tenancy, so most of its non-functional weight is security. It extends U1's security requirements (`../../u1-walking-skeleton/nfr-requirements/security-requirements.md`, NFR5.1 to NFR5.9, NFR14.1 to NFR14.3), which all still apply. Rule IDs refer to `../functional-design/rules.md`; workflows (W1 to W13) to `../functional-design/functional-spec.md`; contracts to `inception/contract-design/contract-summary.md`; requirements to `inception/requirements-analysis/requirements.md`. Answers are `Q<n>` in `nfr-requirements-questions.md`; `summary` means an assumption confirmed there. IDs below are U2's own.

## Authentication

| ID | Requirement | Pass/fail check |
|---|---|---|
| NFR5.1 | All sign-in, password set and reset, email verification and session handling goes through Better Auth; no code of ours stores, hashes or compares a password (BR1.1) | Code review and a test that searches the schema: no password column outside Better Auth's own tables |
| NFR5.2 | Only an email with an active account or a pending, unexpired invitation in the address's organisation can sign in there, by any method; every refusal uses the same message and timing whether or not the email exists anywhere (BR1.3, BR1.6) | Tests: uninvited email by password, Google and Microsoft refused with identical bodies; an email used in organisation B refused at A with the same body |
| NFR5.3 | An email has an account in at most one organisation on the whole service, compared ignoring letter case and never stripping a "+tag" (Q3, BR1.6) | Tests: inviting `Theo@x.example` in B when `theo@x.example` exists in A is refused without naming A; `theo+b@x.example` is accepted |
| NFR5.4 | Google and Microsoft sign-in accept only a verified email from the provider, and Microsoft accepts any work tenant because only invited emails get in (summary) | Tests with stubbed providers: an unverified email is refused; an invited email from another tenant is accepted |
| NFR5.5 | 5 wrong passwords for one account within 15 minutes block password sign-in for it for 15 minutes; single sign-on is not blocked (BR1.5) | Test: sixth attempt within the window answers `429 rate-limited` with `Retry-After`, even with the right password; a Google sign-in still works |
| NFR5.6 | Sessions last 7 days and are refreshed at most once a day; ending a person's sessions on deactivation takes effect on their next request (BR3.4, summary) | Tests: an 8-day-old session is refused; a deactivated person's existing session is refused on the next call |
| NFR5.7 | Operators sign in through a separate Better Auth setup with its own tables and its own cookie, valid only at the operator address, and must pass a time-based authenticator-app code; an operator with no second factor enrolled cannot sign in. Operator sessions last 8 hours with no refresh (BR7.8, summary) | Tests: an operator cookie is refused at an organisation's address and an organisation cookie at the operator address; a correct password without the code is refused; a 9-hour-old operator session is refused |
| NFR5.8 | Rate limits, kept in the database so every `api` copy shares them: sign-up 5 per IP address per hour; invitations 100 per organisation per day; password reset 3 per account per hour (summary) | Tests: the next request past each limit answers `429` with `Retry-After` |

## Authorisation

| ID | Requirement | Pass/fail check |
|---|---|---|
| NFR5.9 | Every request resolves the organisation, the caller and the effective role on the server before any data is read or changed, in the order of W3; the role is read from the database on every request, never from the session (BR2.3, BR3.3) | Tests: a role change and a group-role change apply on the very next request; every `/v1` route and MCP tool refuses a Reader's write with `403` |
| NFR5.10 | Only Admins invite, change roles, manage groups, service accounts, chat workspaces, settings and personal-data requests; the last person whose own role is Admin cannot be demoted or deactivated (BR3.1, BR3.2, BR2.7, BR4.1, BR5.7) | Tests per Admin route: a Contributor and an Approver get `403`; demoting the last Admin answers `409 conflict` |
| NFR5.11 | Service accounts hold only Reader or Contributor; their token is shown once, stored only as Better Auth's API-key hash, does not expire, and stops working on the next use after revocation (BR4.1, BR4.2) | Tests: creating an Approver service account answers `422`; no table holds the plain token; a revoked token answers `401` |
| NFR5.12 | The chatbot's acting-identity header is accepted only with its system credential on the internal address; the workspace must be linked to the `X-Organisation-Id` organisation, and the chat user's link email must match an active account there at that request (C1, BR4.3, BR4.4) | Tests: the header on the public address is ignored; a workspace linked to B used with A's id answers `404`; a deactivated person's chat identity gets `403` |
| NFR5.13 | Self-hosted first-run setup is open only while no person's own role is Admin, and the claim is one transaction that locks the organisation (BR6.9, Q5 of the design) | Test: two concurrent setup completions leave exactly one Admin |

## Data protection and privacy

| ID | Requirement | Pass/fail check |
|---|---|---|
| NFR6.1 | Logs, metric labels, error `detail` fields and job payloads contain ids only: never an email address, a display name, a token, a reason text, or item or source content (BR5.8) | Test: requests carrying marker strings in email, name and reason; no marker appears in any log line, metric or error body |
| NFR6.2 | Erasing a person clears every place U2 holds their name or email in one transaction: the account, Better Auth's records for it, invitations to that email, and their chat identity links (BR3.7) | Test: after erasure, a search of every U2 table and Better Auth's tables for the person's email and name finds nothing; their history still shows their id |
| NFR6.3 | Raw source content is returned only to Admins while the policy is "keep raw" (enforced by U8 using U2's policy, BR5.3) | Covered by U8's tests; U2 tests that the policy value is returned correctly to U8's interface |

## Accountability

| ID | Requirement | Pass/fail check |
|---|---|---|
| NFR9.1 | Admin activity entries, organisation status changes and support access entries are insert-only: the `api` role has no `UPDATE` or `DELETE` on them and no route or tool changes them (BR5.6, BR7.6) | Tests as the `api` role: `UPDATE` and `DELETE` on each table get "permission denied"; the OpenAPI and C9 documents list no such operation |
| NFR9.2 | Every Admin change and every support read writes its record in the same transaction as the change or before the data is returned; if the record cannot be written, nothing happens (BR5.6, BR7.5) | Tests with the record insert forced to fail: the change is not saved and the support read returns nothing |

## Organisation isolation

| ID | Requirement | Pass/fail check |
|---|---|---|
| NFR14.1 | Every U2 table holding an organisation's data has row-level security on the organisation: invitations, groups and members, service accounts, chat workspace links, chat identity links, settings, Admin activity, status changes, support sessions and support access entries. Outside it, each with its reason: `organisations` (read to resolve an address), operator accounts (outside every organisation) and Better Auth's tables (looked up before the organisation is known; each row carries the organisation) | Test as the `api` role with A set: each table returns no B row, and an insert with B's id is refused |
| NFR14.2 | Cross-organisation lookups (an email used elsewhere, a workspace linked elsewhere, active organisations for the scheduler, support session checks) run only inside Tenancy under the privileged system role, and return only a yes/no or an id, never another organisation's data | Code review: the system role is used only in Tenancy's module; tests that each lookup's result names no other organisation |
| NFR14.3 | U2 owns the shared isolation test harness: for every route, MCP tool, job type and export, it acts as organisation B on A's data and expects nothing back and nothing changed. CI fails when a route, tool or job type has no isolation test | CI lists every route, tool and job type and checks each has one |
| NFR14.4 | Support reads set the support session's organisation on the connection and run read-only under row-level security (BR7.5) | Test: a support session for A cannot return B's item even when B's item id is asked for |

## Threats considered

| Threat | Covered by |
|---|---|
| Someone signs in to an organisation they were not invited to | NFR5.2, NFR5.4 |
| Password guessing | NFR5.5, NFR5.8 |
| Account enumeration across organisations | NFR5.2, NFR5.3 |
| A stolen session or token used at another organisation | NFR5.9 and U1 NFR14.2 |
| Privilege escalation through groups or service accounts | NFR5.9, NFR5.10, NFR5.11 |
| A chat user impersonating someone else | NFR5.12 |
| Takeover of a new self-hosted install | NFR5.13; first visitor becomes Admin by design (Q5), so the install should not be reachable by others until setup is done |
| An operator reading knowledge without trace | NFR5.7, NFR9.1, NFR9.2, NFR14.4 |
| Personal data left behind after erasure | NFR6.2 |
| One organisation reads another's people or settings | NFR14.1 to NFR14.3 |

## Sources
- `../functional-design/rules.md` (BR1 to BR7), `../functional-design/functional-spec.md` (W1 to W13).
- `inception/requirements-analysis/requirements.md` (NFR5, NFR6, NFR9, NFR14; FR11, FR14.2 as changed on 2026-11-30).
- `inception/contract-design/contract-summary.md` (C1 authentication and organisations, C7 Access, C9).
- `nfr-requirements-questions.md` Q1 to Q3 and its confirmed summary.
