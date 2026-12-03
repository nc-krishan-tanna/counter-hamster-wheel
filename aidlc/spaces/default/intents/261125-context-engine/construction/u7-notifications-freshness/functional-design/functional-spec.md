# Functional Specification — U7 notifications and freshness

Source of truth for U7's workflows and state transitions. Data shape is in `entities.md`, decision logic in `rules.md`. This Unit implements US5.2, US5.3 and US5.4 from `inception/user-stories/stories.md`.

## Scope

In U7:
- The daily stale check and reminders (US5.2).
- The web inbox, per-person email preferences and email delivery through the existing `email.send` job.
- "Still correct" confirmations (US5.4).
- Each person's stale-and-due list (US5.3, its API; U18 builds the screen).
- The `Notify` interface (C7), which U6 will call for proposal events. It replaces the placeholder that U2 (`support-session-opened`) and U3 (`item.unowned`) already call, so those two kinds are served from U7 on (NFR design Q1).

Not in U7 (decided in the questions file):
- Slack and Teams delivery: U16 adds it, including the chat half of AC5.2.1 (Q3). Until then, reminders reach people in the web inbox and by email.
- Temporary-context checks (FR1.6): U6 builds the whole check (Q5).
- A digest email: each reminder is its own notification and email. A daily digest can come later if people find it noisy.
- Deleting old notifications: none in U7.

## Workflows

### W1 Daily check (api job runner)
1. Starting the run: every 10 minutes a timer in `api` (started with the job runner, like U2's alerts) checks whether it is past 06:00 UTC and, for each active organisation (U2 `activeOrganisations`) with no FreshnessRun row for today, enqueues `freshness.daily-check` inside that organisation's transaction with key `freshness:<runDate>` and payload `{ runDate }` (C3). The key makes repeats from other ticks or other `api` copies return the same job; a tick after `api` was down past 06:00 is the catch-up.
2. The `freshness.daily-check` handler runs in `api`'s job runner, like U3's `user.deactivated` (NFR design Q4), under `withOrganisation` for the job's organisation.
3. The handler fixes `runTime` as the moment it starts, and reads stale items through U3 `staleItems(runTime)` (BR1.2).
4. For each stale item, in its own transaction:
   1. Re-check staleness and decide whether a reminder is due (BR1.1, BR1.3, BR1.5). If not, or if the item has been archived since the list was read, go to the next item.
   2. Read the owners with U3 `currentOwners` and work out the recipients (BR1.4). With none, log the item id, count it and go to the next item.
   3. Insert the ReminderLog row (skipping the item if it already exists) and call `Notify.notify(recipient, item-stale, item)` for each recipient (BR1.5, BR2.1, BR2.2).
5. Queue reminder emails (BR2.2): for each recipient with reminders of this `runDate` not yet emailed, in one transaction per recipient, queue `email.send` for the oldest-due ones until the recipient has 10 for the date. When any remain, set `moreWaiting` to their number on the last one queued.
6. Upsert the FreshnessRun row, complete unless the run stopped early, and log counts only: items checked, items reminded, notifications written, emails queued, items with no recipient, and `truncated`.
7. A failure on one item does not stop the others. The job fails, and retries per C3, only when the run could not read the stale items. A retry skips items already reminded for that `runDate` (BR1.1).
8. The run is bounded: it stops taking new items after 50 seconds, still runs step 5 for what it did, records itself as truncated and enqueues a follow-up with key `freshness:<runDate>:cont:<n>`, at most 3 per date. The handler refuses a `runDate` other than today or yesterday in UTC.

### W2 Notify and email (api and worker)
1. A caller (W1, later U6) calls `Notify.notify(recipientId, kind, subjectRef)` inside its own transaction.
2. U7 writes the Notification (BR2.1); a repeat with the same recipient, kind and subject on the same UTC day writes nothing and stops here.
3. If BR2.2 allows, U7 enqueues `email.send` with `{ kind: "notification", subjectId: notificationId }` in the same transaction. The exception is `item-stale`, whose emails W1 step 5 queues with the cap.
4. The worker's existing email handler (U2) calls `GET /internal/emails/notification/{notificationId}`. The api answers `{ to, subject, text }`, or 404 when BR2.3 says not to send. The link in the text is built the same way as U2's emails, from the organisation's address and the public base domain.
5. The worker sends through the configured `Mailer` and retries or dead-letters as BR2.3 says.

This needs two small changes in U2's code, which U2 owns and U7 extends: the worker's `EMAIL_KINDS` (`worker/src/mailer/index.ts`) gains `notification`, so the handler stops treating it as a bad payload; and U2's `emailMessage` (behind `/internal/emails/:kind/:subjectId`, `api/src/routes/u2.ts`) gains a `notification` branch that calls U7 for the message.

### W3 Confirm "still correct" (api)
1. A signed-in person posts `POST /items/{itemId}/confirmations`.
2. U7 checks the item exists and is active, then BR3.1 with U3's current owners and U2's role.
3. U7 calls U3 `recordConfirmation(itemId, userId)`, reads the item back through U3 `getItems` (BR3.2), and answers 201 with the item's new `lastReviewedAt` and its due date.

### W4 Stale-and-due list (api)
1. A signed-in person calls `GET /me/items/attention`.
2. U7 finds the items the person owns as a human owner (U3 `itemsOwnedBy` for the person and for each group they belong to, `groupsOf`), removes duplicates, and adds unowned items for an Approver or Admin (BR4.1). It reads titles, review dates and periods through U3 `getItems`, which also drops archived items, then computes each item's due date and state.
3. It answers `{ entries: AttentionEntry[], upToDate: boolean, leftOut: number }`, earliest due first (BR4.2). There is no pagination: the list holds at most 200 items needing attention, and `leftOut` counts the rest. Service accounts get 403: the list is for people.

### W5 Inbox and preferences (api)
1. `GET /notifications` lists the caller's notifications, newest first, with C1 cursor pagination, each with its subject's current title and a `read` flag (BR2.5).
2. `POST /notifications/{notificationId}/read` sets `readAt` once; repeating it changes nothing (BR2.5).
3. `GET /notification-preferences` lists each kind with its email switch (default on). `PUT /notification-preferences` takes `{ preferences: [{ kind, email }] }` and sets one or more kinds (BR2.6).

## State machines

**Notification**

```mermaid
stateDiagram-v2
    [*] --> unread: notify
    unread --> read: recipient marks it read
    read --> read: marked again (no change)
```
<!-- Text fallback: a notification starts unread when it is created and becomes read when its recipient marks it; marking it again changes nothing. -->

**Item freshness, as U7 sees it** (stored by U3, worked out on read)

```mermaid
stateDiagram-v2
    [*] --> fresh: created or approved change
    fresh --> dueSoon: within 7 days of its due date
    dueSoon --> stale: due date passed
    fresh --> stale: due date passed
    stale --> fresh: confirmed or changed
    dueSoon --> fresh: confirmed or changed
```
<!-- Text fallback: an item is fresh after it is created, changed or confirmed; it is due soon within 7 days of its due date and stale once the date passes; a confirmation or an approved change makes it fresh again. -->

## Contract changes (additive)

- **C1** (tag `notifications`): `GET /notification-preferences`; `POST /notifications/{notificationId}/read`; `GET /notifications` answers `{ notifications, nextCursor }`; `GET /me/items/attention` answers `{ entries, upToDate, leftOut }`. Internal address only: the new `notification` kind on U2's `GET /internal/emails/{kind}/{subjectId}`.
- **C3**: U7 sends email through U2's `email.send` job with the new kind `notification`. `notification.deliver` stays reserved for Slack and Teams, which U16 builds (Q3). `freshness.daily-check` is unchanged.
- **C7**: `Notify.notify` keeps its signature. Its description changes from "enqueues notification.deliver" to "enqueues email.send (kind notification) when the recipient gets email; U16 adds notification.deliver for chat". It refuses a recipient or subject outside the current organisation.

## Entity-relationship view (derived from `entities.md`)

```mermaid
erDiagram
    User ||--o{ Notification : receives
    User ||--o{ NotificationPreference : chooses
    Item ||--o{ Notification : "is the subject of"
    Item ||--o{ ReminderLog : "is reminded in"
```
<!-- Text fallback: a user receives many notifications and has one preference per kind; an item is the subject of many notifications and has a reminder log row for each daily run that reminded anyone. -->

## Rules summary (derived from `rules.md`)

- Daily check: once per organisation per date (BR1.1); stale per U3 (BR1.2); reminded when first stale, then weekly (BR1.3); to agent owners plus human owners, or Approvers and Admins when no active person owns it (BR1.4); one transaction per item (BR1.5).
- Notifications: always in the inbox (BR2.1); email copy per preference (BR2.2), looked up at send time and retried (BR2.3), title and link only (BR2.4); only your own (BR2.5); email switch per kind (BR2.6).
- Confirmations: human owners, or Approvers and Admins for unowned items (BR3.1); reset through U3 (BR3.2).
- My list: my stale and 7-day-due items, earliest first (BR4.1); "up to date" when empty (BR4.2).
