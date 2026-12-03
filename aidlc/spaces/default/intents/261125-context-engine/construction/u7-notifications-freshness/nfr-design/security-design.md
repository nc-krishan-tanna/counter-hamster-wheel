# Security Design — U7 notifications and freshness

How U7 meets its security requirements (`../nfr-requirements/security-requirements.md`). Decisions are in `nfr-design-questions.md` (summary confirmed). Every part reuses what U2 to U5 already run; U7 adds no new way in.

## Who may call what

| Route | Caller | Check, in this order |
|---|---|---|
| `GET /notifications`, `POST /notifications/{id}/read` | signed-in person or service account | U2 principal resolution (401 without one); then `recipient_id = caller` in the query, so another person's id is simply not found (404) |
| `GET`/`PUT /notification-preferences` | signed-in person | 401; service account 403; body schema (below) |
| `GET /me/items/attention` | signed-in person | 401; service account 403 |
| `POST /items/{itemId}/confirmations` | signed-in person | 401; service account 403; item active in this organisation, else 404; BR3.1 role and ownership, else 403 |
| `GET /internal/emails/notification/{id}` | worker system credential with `X-Organisation-Id` | U2's existing internal route class (`routeClass: 'internal'`), never routed by Caddy; U7 only adds the `notification` branch to `emailMessage` |

The checks are U2's route classes and principal hooks, declared on each route; U7 writes no new auth code (NFR5.1, NFR5.2). Each refusal in the table has its own test.

## Input validation (NFR5.3)

- Every body and query is a Fastify JSON schema with `additionalProperties: false`, as for U3 to U5. The preferences body is `{ preferences: [{ kind, email }] }`, `kind` from the closed list, at least one and at most one entry per kind; anything else answers 422.
- Path ids are checked as UUIDs before any read (U2's `isUuid`), so a bad id is 404, not a database error.
- The `freshness.daily-check` job payload is checked by the handler: `{ runDate }` only, a date that is today or yesterday in UTC (NFR10.7). A bad payload fails the job without retry (`retryable: false`), like U2's `email.send`.
- The daily check has no route at all (Q4): only `api`'s start timer and its own follow-ups enqueue it.

## Notify's boundary (NFR5.5, Q1)

`Notify.notify(trx, recipientId, kind, subjectRef)` runs inside the caller's organisation transaction, so row-level security applies to every read it makes:

1. `kind` must be one of `item-stale`, `item.unowned`, `support-session-opened`; anything else throws (a programming error in the caller, so the caller's transaction fails).
2. `subjectRef` is parsed as `<type>:<uuid>`, with `type` `item` or `support-session`. An `item` must be active in this organisation; a `support-session` must exist in this organisation. Otherwise not-found, which fails the caller's transaction.
3. The recipient must be an active user or service account of this organisation.
4. The insert uses the same-day unique key (Q2), so a repeat writes nothing.

Tests call Notify with organisation B's recipient, item and support session while inside A, with an archived item, an unknown kind and a malformed subject.

## Data kept out of logs, metrics and jobs (NFR6.1, NFR6.2)

- Job payloads: `{ runDate }` for the daily check, `{ kind: 'notification', subjectId }` for email. Nothing else.
- Log lines: organisation id, item or notification id, counts, error code. The email lookup's answer (`to`, title) is never logged; provider error text is reduced to its code by U2's mailer, which U7 does not change.
- Metrics: no organisation label on U7's own metrics, no ids, no titles.
- Emails: the subject's title and a link, built like U2's emails from the organisation's address and the public base domain; for `support-session-opened`, the fact that a session opened and when it ends, no operator detail beyond what the Admin already sees in the support log. They go only to recipients chosen by BR1.4 (reminders) or by the caller (U2, U3), who already see the subject.
- Test: one test runs a full daily check, an email lookup and a failed send, then scans the captured log lines for the item title, the recipient's email address and the provider's error text, and finds none.

## Isolation (NFR14.1, NFR5.4)

- Row-level security on `notifications`, `notification_preferences`, `reminder_log` and `freshness_runs`, with the same policy as U3's tables (`organisation_id = current_setting(...)`), created in U7's migration.
- The only cross-organisation read is the missed-run gauge, a `SECURITY DEFINER` function in Tenancy's system schema, called through U2's system pool (`sys`), returning one count. It follows `active_organisations()` exactly.
- The isolation suite gains: B cannot list, mark read or receive A's notifications; B cannot confirm A's item; a daily check for A never reminds B's people.

## History (NFR9.1)

Confirmations go only through U3's `recordConfirmation`, which appends to the item history. U7 has no update or delete path for it.

## Secrets (NFR5.6)

None added. Email uses U2's existing mailer settings.

## Threats considered

| Threat | Design answer |
|---|---|
| Guessing notification ids | Query filters on `recipient_id = caller` under RLS; 404 for any miss |
| A Reader or non-owner confirming to hide a stale item | BR3.1 checked after the item check; audit in U3 history |
| Flooding reminders | No route to the daily check; same-day key and ReminderLog stop repeats; 10-email cap |
| A later caller storing another organisation's ids | Notify's checks run under the caller's RLS transaction |
| Notifying about a hidden support session | Subject must exist in the organisation; only U2 calls that kind, to Admins |

## Sources
- `../nfr-requirements/security-requirements.md` NFR5.1 to NFR5.6, NFR6.1, NFR6.2, NFR9.1, NFR14.1.
- `../functional-design/rules.md` BR2.1, BR2.5, BR2.6, BR3.1.
- `nfr-design-questions.md` Q1, Q2, Q4.
- `inception/contract-design/contract-summary.md` C1, C3, C7.
