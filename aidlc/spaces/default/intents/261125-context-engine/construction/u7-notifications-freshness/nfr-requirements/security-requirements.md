# Security Requirements — U7 notifications and freshness

Answers are in `nfr-requirements-questions.md` (summary confirmed). Rules referenced are in `../functional-design/rules.md`.

## Requirements

| ID | Requirement | Measure |
|---|---|---|
| NFR5.1 | Every public U7 route checks the caller on the server | No credential gives 401 on every route. `GET /notifications` and `POST /notifications/{id}/read` take a signed-in person or a service account (an agent reads its own inbox). `GET`/`PUT /notification-preferences` and `GET /me/items/attention` take a signed-in person only; a service account gets 403. `POST /items/{id}/confirmations` follows BR3.1: 404 for an unknown or archived item, 403 for a Reader, a non-owner or a service account, unowned items only for Approvers and Admins. A test covers each refusal |
| NFR5.2 | Worker-only routes are reachable only on the internal address | `GET /internal/emails/notification/{id}` accepts only the worker's system credential with `X-Organisation-Id`, as for U2's and U4's internal routes; Caddy never routes them. A test calls it through the public address and with a user's session and expects refusal |
| NFR5.3 | Request bodies are validated at the boundary | The preferences body allows only `{ preferences: [{ kind, email }] }` with a known kind (BR2.6); unknown fields are refused with 422. The daily-check job payload holds only `{ runDate }`, which must be today or yesterday in UTC (NFR10.7) |
| NFR5.4 | A caller can reach only their own notifications | Another person's notification id answers 404, never 403, so ids cannot be probed (BR2.5) |
| NFR5.5 | Notify cannot store another organisation's ids or point at a hidden item | `Notify.notify` refuses a recipient or subject outside the current organisation, and an archived subject (BR2.1). Every member may see every active item (U3), so an active item in the same organisation is always one the recipient may see. Tests call it with organisation B's ids inside A, and with an archived item |
| NFR5.6 | No new secret | U7 adds no key or token; email uses U2's existing mail provider settings |
| NFR6.1 | No item content in logs, metrics or jobs | Log lines, metric labels and job payloads carry ids, counts, kinds and error codes only (BR2.4); a test reads the log lines of a full daily check, an email lookup and a failed send and finds no item title, no email address and no provider error text |
| NFR6.2 | Emails carry only what the recipient may see | The email holds the item title and a link, sent only to a recipient chosen by BR1.4, who may already see that item (all members see approved items) |
| NFR9.1 | Confirmations stay in the item's history | A confirmation is written through U3 `recordConfirmation`, append-only; U7 offers no way to edit or remove it |
| NFR14.1 | Organisations stay apart | Row-level security on `notifications`, `notification_preferences`, `reminder_log` and `freshness_runs`, keyed on the organisation; only the missed-run gauge reads across organisations, under the system role, and returns a count only. The isolation check covers every new route, the `freshness.daily-check` job and the `notification` email kind: organisation B never reads, marks, confirms or is reminded about A's data |

## Threats considered

| Threat | Answer |
|---|---|
| Guessing notification ids to read others' inbox | NFR5.4, NFR14.1 |
| A Reader or non-owner resetting a review date to hide a stale item | NFR5.1 (BR3.1) |
| Starting the daily check from outside to flood reminders | It has no route: only `api`'s start timer and its own follow-ups enqueue it; and BR1.1 makes a repeat send nothing new |
| A bug in a later caller (U6) storing cross-organisation notifications | NFR5.5 |
| Email bombing a person who owns many items | Email cap, `reliability-requirements.md` NFR10.3 |

## Sources
- `nfr-requirements-questions.md`.
- `../functional-design/rules.md` BR1.1, BR1.4, BR2.1, BR2.4, BR2.5, BR2.6, BR3.1.
- `inception/contract-design/contract-summary.md` C1 (internal address, worker access).
- `inception/requirements-analysis/requirements.md` NFR5, NFR6, NFR9, NFR14.
