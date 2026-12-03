# NFR Design Questions — U7 notifications and freshness

The NFR requirements are settled (`../nfr-requirements/`). Reading the code found that `Notify` already has two callers, so three design choices are left.

## Q1. [Architect] What does Notify do with the two kinds already in the code?

U2 calls `Notify` when a support session opens (kind `support-session-opened`, subject `support-session:<id>`, to every Admin), and U3 calls it when a person's deactivation leaves an item with no owner (kind `item.unowned`, subject `item:<id>`, to Approvers and Admins). Both run today against a placeholder that does nothing. The functional design only lists `item-stale` with an item subject, so U7 would refuse these calls and break U2 and U3.

A. Accept all three kinds now: the inbox, email switch and email text cover `item-stale`, `item.unowned` and `support-session-opened`; Notify checks each subject type belongs to the organisation (an active item, or a support session of this organisation); the existing call sites stay as they are
B. Accept all three, and also rename U3's `item.unowned` to `item-unowned` so every kind is spelled the same way (one-line change in U3 and its test)
C. Accept only `item-stale`; the other two kinds are silently dropped until a later Unit adds them
X. Other (please specify)

[Answer]: A. Accept all three

## Q2. [Architect] Should Notify skip a repeat of the same notice?

U3's deactivation job can run twice for the same person (a retry) and would then notify the same Approvers about the same unowned item again; its code says it expects U7's Notify to remove the duplicate. The daily check already avoids repeats through its own reminder log.

A. Skip a repeat on the same UTC day: a second call with the same recipient, kind and subject on the same day writes nothing and queues no email (a unique key in the database); a reminder a week later is still written
B. Skip a repeat while the first is still unread: one unread notice per recipient, kind and subject; a weekly reminder for an item the person never opened is not written again
C. No skipping: every call writes a notice; callers that retry must avoid repeats themselves
X. Other (please specify)

[Answer]: A. Skip a repeat on the same UTC day

## Q3. [Developer] Where does U7's code live?

Contract C7 says each module inside `api` exports one interface from its `index`, and others import only that. U6 and later units will import `Notify`; nothing outside U7 imports the daily check.

A. Two modules: `api/src/notifications/` (Notify, inbox, preferences, the email message) and `api/src/freshness/` (daily check, confirmations, the stale-and-due list), with freshness using notifications through its index; the worker's scheduler goes in `worker/src/freshness/`
B. One module `api/src/notifications/` holding all of it
X. Other (please specify)

[Answer]: A. Two modules

## Q4. [Architect] Follow-up found after the summary: where does the daily check run?

Since U3, `api` runs a job runner for handlers that need the knowledge tables (`user.deactivated` runs there). The functional design had the worker call a new internal route instead.

A. `freshness.daily-check` (and its 06:00 schedule handler) run in `api`'s job runner, like `user.deactivated`: no new internal route and no worker HTTP timeout; the 50-second bound, follow-ups and catch-up stay; the worker only gains the `notification` email kind. This replaces Q3's "scheduler in `worker/src/freshness/`"
B. Keep the internal route as designed
X. Other (please specify)

[Answer]: A. api job runner

## Consolidated Summary Confirmation

Does this all look correct before I generate the artifact?

- Notify accepts three kinds now: `item-stale`, `item.unowned` and `support-session-opened`, each with an inbox entry, an email switch and its own email text; it checks each subject (an active item, or a support session) belongs to the organisation; U2's and U3's call sites stay as they are (Q1)
- A second call with the same recipient, kind and subject on the same UTC day writes nothing and queues no email, enforced by a unique key; a weekly reminder is still written (Q2)
- Two modules: `api/src/notifications/` (Notify, inbox, preferences, email message) and `api/src/freshness/` (daily check, confirmations, stale-and-due list); the worker's scheduler in `worker/src/freshness/` (Q3)
- Because of Q1 and Q2, the functional design's Notification kinds, subject types and BR2.1 are widened to match

- Looks correct
- Request changes

[Answer]: Looks correct
