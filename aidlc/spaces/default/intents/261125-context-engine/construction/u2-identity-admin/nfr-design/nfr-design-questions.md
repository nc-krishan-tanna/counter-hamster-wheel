# NFR Design Questions — U2 identity, admin and organisations

U2's NFR requirements (`../nfr-requirements/`) and U1's patterns (Fastify hooks, Kysely, row-level security, pg-boss, Better Auth, Caddy) settle most of the design. The NFR review (`../nfr-requirements/reviews/review-01.md`) raised hardening points; all but one are settled with defaults listed in the summary at the end. One needs your call.

## Q1. [Product owner] What does an Admin see when they invite an email that already has an account in another organisation?

With one organisation per email, the invitation must be refused. If the refusal says "this email is already in use", any Admin can test whether an address is a customer of the hosted service, up to 100 invitations a day. Hiding it makes a failed invitation look like a sent one.

A. Neutral answer. Every invitation shows "Invitation sent". An email already used elsewhere receives a message saying an organisation tried to invite them and that they need a different address (for example a "+tag" address). The Admin learns nothing; the invited person can act on it.
B. Say it is in use. "This email can't be invited; ask the person for another address." Simple and clear, and the probing risk is accepted and written down.
C. Neutral answer to the Admin, as in A, and no email to the person either. Nobody learns anything; the invitation simply never arrives.
X. Other (please specify)

[Answer]: B

## Consolidated Summary Confirmation

Your answer:
- Invitation clash (Q1): the Admin is told the email can't be invited and to ask for another address. The risk that an Admin can probe whether an email is used elsewhere on the service is accepted and written down, limited by the 100-invitations-a-day cap.

How I will settle the review's other points, unless you say otherwise:
- Refusal timing: every sign-in and invitation refusal is padded to the same minimum response time (300 ms), so an existing and an unknown email can't be told apart by timing; tested over 50 runs, with medians within 50 ms of each other.
- Second factor: 5 wrong authenticator-app codes within 15 minutes lock that operator's sign-in for 15 minutes; the password lockout applies to operators too.
- Password guessing across many accounts: besides the per-account lockout, one IP address may make at most 30 password sign-in attempts per 15 minutes. The per-account lockout can be used to lock someone out for 15 minutes; this is accepted, because Google and Microsoft sign-in stay open.
- Client address: `api` trusts the forwarded-for header only from Caddy on the private network; a header set by the caller is ignored; tested.
- New self-hosted install: as you chose, the first visitor becomes Admin. At every start while setup is open, `api` logs a warning that first-run setup is open, and the install guide says to finish setup before exposing the install.
- Permission checks: one indexed query per request reads the person, their groups' roles and the organisation status together; nothing is cached, so changes apply at once.
- Emails are sent by a pg-boss job `email.send` holding only ids; the worker reads the address at send time, so an erased person is never mailed.
- Alerts: sign-in failures above 20% of attempts for 10 minutes, any email dead letter, and any support session opened (information only).

Does this all look correct before I generate the artifact?

- Looks correct
- Request changes

[Answer]: Looks correct
