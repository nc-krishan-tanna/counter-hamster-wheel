# Security Design — U2 identity, admin and organisations

How U2 meets `../nfr-requirements/security-requirements.md` with the stack in `../nfr-requirements/tech-stack-decisions.md`. It extends U1's security design (Fastify hooks, Better Auth, row-level security, three database roles), which still applies. Rules are `BRx.y` in `../functional-design/rules.md`; workflows `W<n>` in `../functional-design/functional-spec.md`; answers `Q<n>` in `nfr-design-questions.md`; `summary` is its confirmed summary. The NFR review's points (`../nfr-requirements/reviews/review-01.md`) are answered here.

## Request pipeline (every request, W3)

Fastify `onRequest` hooks run in this order; each stops the request on failure.

| Step | What it does | Refusal | Requirement |
|---|---|---|---|
| 1. Client address | Fastify `trustProxy` set to the private Compose network only, so `request.ip` comes from Caddy's forwarded-for header and a caller-supplied header from anywhere else is ignored | — | review R-05 |
| 2. Organisation | Tenancy resolves the address (or `X-Organisation-Id` on the internal address with a system credential) to an organisation and its status | `404 not-found`, `403 organisation-suspended` | NFR5.9, BR6.3, BR7.1 |
| 3. Credential | Better Auth session cookie, API-key bearer token, or system credential (chatbot, worker) | `401 unauthenticated` | NFR5.6, NFR5.11 |
| 4. Same organisation | The credential's organisation must equal step 2's | `404 not-found` | BR6.5 |
| 5. Principal | One query, run with the organisation set, returns the person's status, own role and the roles of their groups; the effective role is the highest (BR2.2). Nothing is cached, so a change applies on the next request | `401` for a deactivated person | NFR5.9, NFR2.1 |
| 6. Permission | `Access.check(principal, action, resource)` against the role table in BR2.1 | `403 forbidden` | NFR5.10 |

```
effectiveRole = max(user.role, ...groups.filter(g => g.hasMember(user)).map(g => g.role))
// order: Reader < Contributor < Approver < Admin; service accounts use their own role
```

**Which steps each kind of route runs.** Not every route has a credential or an organisation; each route is registered under exactly one class, and a route with no class fails start-up.

| Route class | Examples | Steps run | Authorisation instead of steps 3 to 6 |
|---|---|---|---|
| Organisation, signed in | `/v1/*`, `/mcp` | 1 to 6 | — |
| Organisation, public | Better Auth's sign-in, verification, reset and invitation-acceptance endpoints; `GET /v1/organisation/public` | 1, 2 | Better Auth's `before` hook checks the email against Tenancy (BR1.3); the limits table applies; refusals padded |
| First-run claim (self-hosted) | `POST /v1/setup` | 1, 2 | The row-locked claim below; answers `404` once an Admin exists |
| Bare service address (hosted) | `POST /signup` and the sign-up page | 1 only (no organisation exists yet) | Sign-up rate limit; `emailInUseElsewhere` and address checks in Tenancy; `404` on a self-hosted install |
| Internal address | worker and chatbot calls | 1 to 6, with step 3 accepting only a system credential and step 2 taking `X-Organisation-Id` | — |
| Operator address | C9 routes, operator Better Auth endpoints | 1, then the operator instance's session and second-factor check; no organisation step | Every C9 route requires an active operator session; support routes also require an open, unexpired support session owned by that operator; `404` on a self-hosted install |
| Health | `/healthz`, `/readyz`, `/metrics` | none | Reachable only on the private network (U1 NFR5.9) |

## Sign-in

- **Library.** Better Auth handles password, Google and Microsoft sign-in, email verification, reset and sessions (NFR5.1). A `before` hook on sign-up and on every social sign-in calls Tenancy: the email must have an active account or a pending, unexpired invitation in the address's organisation (BR1.3); otherwise the hook refuses before Better Auth creates anything.
- **One organisation per email.** Better Auth's `user.email` stays unique across the service. Emails are lower-cased before storage and comparison; nothing strips a "+tag" (NFR5.3). An invitation or sign-up for an email that has an account or a pending invitation in another organisation is checked by Tenancy under the system role (NFR14.2) and refused.
- **Invitation clash (Q1).** The Admin is told plainly: `409 conflict`, "This email can't be invited; ask the person for another address." This lets an Admin learn that an email is in use somewhere on the service. **Accepted risk** (Q1): it is limited by the 100-invitations-a-day cap (NFR5.8) and never names the organisation.
- **Refusal timing (review R-01).** Every sign-in refusal (unknown email, wrong password, not invited, locked) and every invitation refusal is held until at least 300 ms after the request began, and Better Auth's password check runs against a dummy hash when the email is unknown, so the work done is the same. Test: 50 runs each for a known and an unknown email; medians within 50 ms (NFR5.2).
- **Lockout does not reveal accounts.** Wrong-password attempts are counted against the lower-cased email string as typed, whether or not an account exists, so an unknown email reaches the same `429` after 5 attempts as a known one (NFR5.2, NFR5.5).
- **Single sign-on.** Google and Microsoft providers require a verified email from the provider; Microsoft uses the "common" endpoint so any work tenant can sign in, because only invited emails get past the hook (NFR5.4).
- **Lockout and limits.** One table of our own, `rate_limit_counters (key, window_start, count)`, outside row-level security because counts are taken before the organisation is known; keys are hashed, never plain emails. Each check is one atomic upsert-and-read, called from Better Auth's `before` hooks and from Fastify `preHandler` hooks, so every `api` copy shares the counts (NFR4.1). Better Auth's built-in limiter is switched off to avoid two counters for one limit.

| Limit | Key | Window | Then | Source |
|---|---|---|---|---|
| Wrong passwords | hash of the lower-cased email as typed, whether or not an account exists (people and operators) | 5 in 15 min | password sign-in refused 15 min (`429`, `Retry-After`) | BR1.5, review R-02 |
| Password attempts | client address | 30 in 15 min | refused until the window passes | review R-03 |
| Wrong authenticator-app codes | operator account | 5 in 15 min | operator sign-in refused 15 min | review R-02 |
| Sign-up | client address | 5 per hour | refused | NFR5.8 |
| Invitations | organisation | 100 per day | refused | NFR5.8 |
| Password reset | account | 3 per hour | refused; the response is the same as success | NFR5.8 |

  **Accepted trade-off (review R-03):** someone who knows an email can lock that person's password sign-in for 15 minutes at a time. Google and Microsoft sign-in are not locked, and the per-address limit slows anyone doing it to many accounts.
- **Sessions.** 7 days, refreshed at most once a day; cookie flags as in U1 (`Secure`, `HttpOnly`, `SameSite=Lax`, no `Domain`). Deactivation deletes the person's sessions in the same transaction, and step 5 refuses a deactivated person anyway (NFR5.6).

## Operators

A second Better Auth instance, mounted only on the operator address, with its own tables (`operator_user`, `operator_session`, `operator_account`, `operator_two_factor`), its own secret and its own cookie `operator_session`. Its two-factor plugin requires an authenticator-app code at every sign-in; an operator without an enrolled factor is refused. Operator sessions last 8 hours with no refresh. The organisation instance never reads the operator tables and vice versa, so neither cookie is accepted at the other's address (NFR5.7). Operators are created only by a command run on the server, never through an API.

## Service accounts and chat

- Service accounts: Better Auth API-key plugin, as in U1. Creation refuses a role above Contributor; the plain key is returned once; revocation disables the key in the same transaction (NFR5.11).
- Chat: the `X-Acting-Chat-Identity` header is read only when step 3 found the chatbot's system credential and the request came on the internal address. `Access.organisationForChatWorkspace` must return the `X-Organisation-Id` organisation, then `resolveChatIdentity` matches the link's email to an active account at that request (NFR5.12).

## First run on a self-hosted install

As chosen in the functional design (Q5 there), the first visitor becomes Admin. The claim runs `SELECT ... FOR UPDATE` on the organisation row, checks that no person's own role is Admin, and creates the Admin in one transaction, so two concurrent claims leave one Admin (NFR5.13). **Mitigation (review R-04):** while setup is open, `api` logs a warning at every start ("first-run setup is open at <address>; finish it before exposing this install"), and the install guide says the same. Test: the warning is logged while no Admin exists and not after.

## Data protection

- **Logs and errors (NFR6.1).** The pino serializer logs request id, organisation id, principal id, route and problem code; it never logs headers, bodies, emails, names or reasons. Problem `detail` texts are fixed strings.
- **Erasure (NFR6.2).** One transaction, run as the `api` role with the organisation set: clear `user.name` and `user.email` (set to a unique placeholder `erased-<userId>@invalid` because Better Auth requires an email; the placeholder carries no personal data), delete Better Auth `account` and `session` rows for the user, clear `invitations.email` for that email, delete `chat_identity_links` for the user, set `erased_at`, write the Admin activity entry.
- **Emails at send time.** `email.send` jobs carry ids only; the worker reads the address through the API when sending, so an erased person is never mailed and no address sits in the queue.

## Accountability and isolation

- **Insert-only tables (NFR9.1).** `admin_activity`, `organisation_status_changes`, `support_access_entries`: the `api` role has `SELECT, INSERT` only; a trigger also refuses `UPDATE` and `DELETE` for every role but `ce_migrate`.
- **Record with the change (NFR9.2).** Each Admin route writes its activity entry inside its own transaction; each support read writes its entry before returning.
- **Row-level security (NFR14.1).** Every new U2 table holding organisation data gets the U1 policy on `organisation_id`. Outside it: `organisations`, the operator tables, and Better Auth's tables, each for the reason in the NFR requirements.
- **System role (NFR14.2).** Tenancy's module is the only code that holds a `ce_system` connection. Its functions return booleans or ids only: `emailInUseElsewhere(email)`, `organisationForChatWorkspace(...)`, `workspaceLinkedElsewhere(...)` (the link check the functional-design review noted), `activeOrganisations()`, and the support-session check. A lint rule forbids importing the system connection outside Tenancy.
- **Support reads (NFR14.4, NFR9.2).** Three steps, in order. (1) Tenancy checks the operator session and the support session under `ce_system`. (2) On an ordinary `api` connection with the support session's organisation set, a normal transaction inserts the support access entry and commits; if the insert fails, nothing is read and the request fails. (3) A second, read-only transaction on the same connection and organisation reads the data and returns it. A read that fails after step 2 leaves its entry in place, so the log may over-record but never under-records.
- **Isolation harness (NFR14.3).** U2 owns `test/isolation/`: it reads the OpenAPI document, the MCP tool list and the job-type list, and fails CI when any entry has no isolation test.

## Sources
- `../nfr-requirements/security-requirements.md` (NFR5.1 to NFR5.13, NFR6.1 to NFR6.3, NFR9.1, NFR9.2, NFR14.1 to NFR14.4), `../nfr-requirements/reviews/review-01.md` (R-01 to R-05).
- `../functional-design/functional-spec.md` (W1 to W13), `../functional-design/rules.md`.
- `inception/contract-design/contract-summary.md` (C1 authentication, C7 Access, C9).
- `nfr-design-questions.md` Q1 and summary.
