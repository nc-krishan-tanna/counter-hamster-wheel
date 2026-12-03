# Business Rules — U7 notifications and freshness

Source of truth for U7's decision logic. Answers are in `functional-design-questions.md` (summary confirmed).

```yaml
rules:
  # BR1 Daily freshness check (US5.2, FR10.2)
  - id: BR1.1
    statement: The daily check runs once a day for each active organisation, for one UTC run date; running it again for the same date reminds no one again.
    category: policy
    applies_to: freshness.daily-check
    trigger: the daily start timer, or a retried job
    logic: "IF a ReminderLog row exists for (item, runDate) THEN skip that item"
    violation: none; the repeat is a no-op
    source: FR10.2, C3
  - id: BR1.2
    statement: An item is stale when it is not archived and its last review plus its review period is before the run time (U3's staleness rule, read through staleItems); an item within its period is not reminded.
    category: calculation
    applies_to: Item (read through U3 staleItems)
    trigger: daily check
    logic: "IF item active AND lastReviewedAt + reviewPeriodDays < runTime THEN stale ELSE skip"
    violation: none
    source: FR10.2
  - id: BR1.3
    statement: A stale item is reminded when it first becomes stale, then again every 7 days until it is confirmed or changed.
    category: policy
    applies_to: ReminderLog
    trigger: daily check, per stale item
    logic: "IF no ReminderLog row with reviewedAt equal to the item's lastReviewedAt THEN remind; ELSE IF the latest such row's runDate is 7 or more days before runDate THEN remind; ELSE skip"
    violation: none
    source: FR10.2, Q1
  - id: BR1.4
    statement: The recipients of a reminder are the item's active agent owners plus, when the item is owned, its owners as active people (a group means its active members), and when it is unowned, the organisation's Approvers and Admins. "Unowned" means no active person after expanding the owners list (U3 expandToPeople); an item owned only by agents, by empty groups or by deactivated people is unowned. BR3.1 and BR4.1 use the same meaning.
    category: policy
    applies_to: reminder recipients
    trigger: a reminder from BR1.3
    logic: "owners = U3 currentOwners(itemId); people = expandToPeople(owners); agents = active service accounts in owners; IF people is empty (unowned) THEN recipients = Access.approvers + agents ELSE recipients = people + agents; remove duplicates"
    violation: "no recipient at all (no Approver or Admin): log the item id and count it; no ReminderLog row, so the next run tries again"
    source: FR10.2, ownership model 1 and 5
  - id: BR1.5
    statement: Each reminder writes one ReminderLog row and one item-stale notification per recipient, in one transaction.
    category: constraint
    applies_to: ReminderLog, Notification
    trigger: a reminder from BR1.3
    logic: "inside the item's transaction, re-check BR1.2 and BR1.3 against the item's current lastReviewedAt (an item confirmed since the list was read is skipped); insert the ReminderLog row with on-conflict-do-nothing, and IF it already existed THEN skip the item (a concurrent or late repeat); reviewedAt is copied from the item's stored value in the database, never round-tripped through the application clock; IF any write fails THEN none of them is kept, and the job retries per C3"
    violation: job retry, then dead letter
    source: FR10.2, NFR10

  # BR2 Notifications and delivery (Notify interface, FR10.2)
  - id: BR2.1
    statement: Every notification goes to the recipient's web inbox; it is written in the caller's transaction and never waits on the queue.
    category: policy
    applies_to: Notify.notify
    trigger: a call from U7 or (later) U6
    logic: "IF the recipient is not an active user or service account of the current organisation, OR the subject (`item:<id>` or `support-session:<id>`) is not an active (unarchived) item or a support session of the current organisation, OR the kind is not a known kind, THEN not-found; ELSE insert Notification with on-conflict-do-nothing on (recipient, kind, subject, UTC day), and IF it already existed THEN stop (a repeat writes nothing and queues no email); THEN apply BR2.2. A service account reads its inbox through the same GET /notifications with its bearer token"
    violation: the caller's transaction fails as a whole
    source: FR10.2, C3, C7, NFR design Q1 and Q2
  - id: BR2.2
    statement: An email copy is queued only when the recipient is an active person with an email address and has not switched email off for that kind.
    category: policy
    applies_to: Notify.notify
    trigger: after BR2.1, same transaction
    logic: "IF recipient is a User AND active AND preference(kind).email is not false THEN: for kind item-stale, leave the email to the run's last step (W1 step 5), which queues at most 10 per recipient per run date, oldest due first, and sets moreWaiting on the last one when any are held back; for any other kind, enqueue email.send {kind notification, subjectId notificationId} now. Each queued email sets emailQueuedAt. ELSE no email"
    violation: none
    source: Q4, NFR Q2
  - id: BR2.3
    statement: At send time the worker reads the email from the api; when the notification is gone, the person is no longer active, or they switched email off since, nothing is sent. A failed send is retried up to 3 times and never blocks what caused it.
    category: policy
    applies_to: email delivery
    trigger: email.send job of kind notification
    logic: "IF lookup returns not-found THEN finish without sending; IF provider 429 or 5xx THEN retry per C3; ELSE IF other 4xx THEN dead-letter"
    violation: dead letter, counted by the existing alert
    source: C3, NFR10
  - id: BR2.4
    statement: The email names the item title, says it needs review and links to it in the web app; it carries no other item content. Logs and job payloads carry ids only.
    category: constraint
    applies_to: email message, logs, jobs
    trigger: email lookup, any log line
    logic: "message = { to, subject, text with the subject's title (item title, or for a support session that it was opened and until when) and link, plus 'and N more in your inbox' when moreWaiting is N }; job payload = { kind, subjectId }"
    violation: none
    source: NFR6
  - id: BR2.5
    statement: A person sees and marks read only their own notifications.
    category: authorization
    applies_to: inbox
    trigger: GET /notifications, POST /notifications/{id}/read
    logic: "IF notification.recipientId is not the caller THEN not-found"
    violation: 404 not-found
    source: FR14.1
  - id: BR2.6
    statement: A person can switch email on or off for each notification kind; the web inbox has no switch; an unknown kind is refused.
    category: validation
    applies_to: NotificationPreference
    trigger: PUT /notification-preferences
    logic: "body = { preferences: [{ kind, email: boolean }] }, no other fields; IF kind not in the allowed list OR any other field is sent (such as a web-inbox switch) THEN validation-failed ELSE upsert"
    violation: 422 validation-failed
    source: Q4

  # BR3 "Still correct" confirmations (US5.4, FR10.4)
  - id: BR3.1
    statement: Only the item's human owners (directly or as a group member) may confirm it; for an unowned item, Approvers and Admins; Readers never.
    category: authorization
    applies_to: POST /items/{itemId}/confirmations
    trigger: a confirmation request
    logic: "IF the item is unknown or not active THEN not-found (checked first); ELSE IF caller role is Reader THEN forbidden; ELSE IF caller in expandToPeople(owners) THEN allow; ELSE IF item unowned (BR1.4 meaning) AND caller is Approver or Admin THEN allow; ELSE forbidden"
    violation: 404 not-found, or 403 forbidden
    source: FR10.4, Q2
  - id: BR3.2
    statement: A confirmation resets the item's review date and is recorded in its history with who confirmed and when, through U3 recordConfirmation; the item is then no longer stale and the reminder cycle starts again.
    category: policy
    applies_to: Item (U3)
    trigger: an allowed confirmation
    logic: "call recordConfirmation(itemId, userId), then read the item through U3 getItems for its new lastReviewedAt and due date; a new lastReviewedAt means BR1.3 finds no reminder for the new cycle; a repeated confirmation just records another confirmation, which is harmless"
    violation: "an item archived between the check and the write: U3's own error, passed on unchanged"
    source: FR10.4

  # BR4 Stale-and-due list (US5.3, FR10.3)
  - id: BR4.1
    statement: A person's list holds the active items they own as a human owner (directly or as a group member) that are stale or due within 7 days, earliest due first; for an Approver or Admin it also holds unowned items (BR1.4 meaning) in the same states.
    category: calculation
    applies_to: GET /me/items/attention
    trigger: the person opens their list
    logic: "candidates = itemsOwnedBy(person) + itemsOwnedBy(each group the person is in), without duplicates, active only; plus unowned active items when the caller is Approver or Admin; dueAt = lastReviewedAt + reviewPeriodDays; IF dueAt <= now THEN stale ELSE IF dueAt <= now + 7 days THEN due-soon ELSE leave out; sort by dueAt then itemId"
    violation: none
    source: FR10.3, Q6
  - id: BR4.2
    statement: An empty list says the person is up to date; another owner's items are never shown.
    category: policy
    applies_to: GET /me/items/attention
    trigger: the person opens their list
    logic: "IF no entries THEN upToDate true; entries are only the caller's own items (BR4.1)"
    violation: none
    source: FR10.3
```

## Rules summary

| ID | Rule | Category | Source |
|---|---|---|---|
| BR1.1 | Daily check once per organisation per UTC date; a repeat sends nothing new | policy | FR10.2 |
| BR1.2 | Stale when the review period has run out (U3); within it, no reminder | calculation | FR10.2 |
| BR1.3 | Remind when first stale, then every 7 days until confirmed or changed | policy | FR10.2, Q1 |
| BR1.4 | Recipients: agent owners plus human owners (groups expanded), or Approvers and Admins when unowned; defines "unowned" | policy | FR10.2 |
| BR1.5 | ReminderLog row and notifications in one transaction | constraint | NFR10 |
| BR2.1 | Every notification is in the web inbox, written in the caller's transaction; three kinds; a same-day repeat writes nothing | policy | C3 |
| BR2.2 | Email copy only for an active person who has not switched it off | policy | Q4 |
| BR2.3 | Email looked up at send time; retried up to 3 times; never blocks | policy | C3 |
| BR2.4 | Email has title and link only; logs and jobs ids only | constraint | NFR6 |
| BR2.5 | Only your own notifications | authorization | FR14.1 |
| BR2.6 | Email on or off per kind; no inbox switch | validation | Q4 |
| BR3.1 | Human owners confirm; unowned: Approvers and Admins; never Readers | authorization | FR10.4, Q2 |
| BR3.2 | Confirmation resets the review date and is in the history (U3) | policy | FR10.4 |
| BR4.1 | My list: my stale items and those due within 7 days, earliest first; Approvers and Admins also see unowned ones | calculation | FR10.3, Q6 |
| BR4.2 | Empty list says up to date; never others' items | policy | FR10.3 |
